import { NextRequest, NextResponse } from 'next/server';
import prisma from '@/lib/prisma';
import { requireAuth } from '@/lib/auth';
import { recordAuditLog } from '@/lib/audit';
import { UserRole } from '@prisma/client';
import { isAttackTechniqueIoc, VtIocType } from '@/lib/vt/extractor';
import { getAuthorizedVtKeys, lookupIocOnVirusTotal } from '@/lib/vt/client';
import { sendEmail } from '@/lib/email/mailer';

export const maxDuration = 60;

async function processJobChunk(jobId: string) {
  const job = await prisma.vtScanJob.findUnique({ where: { id: jobId } });
  if (!job || ['COMPLETED', 'PARTIALLY_COMPLETED', 'FAILED', 'CANCELLED', 'PAUSED'].includes(job.status)) {
    const items = await prisma.vtScanJobItem.findMany({
      where: { jobId },
      include: { ioc: true },
    });
    return { job, results: items.map((i) => i.ioc) };
  }

  await prisma.vtScanJob.update({
    where: { id: jobId },
    data: { status: 'RUNNING' },
  });

  const settings = await prisma.vtScanSetting.upsert({
    where: { id: 'default' },
    update: {},
    create: {
      id: 'default',
      urlLookupEnabled: true,
      cacheTtlHours: 24,
      requestsPerMinutePerKey: 4,
    },
  });

  const keys = getAuthorizedVtKeys();
  const chunkSize = Math.max(2, keys.length);

  const queuedItems = await prisma.vtScanJobItem.findMany({
    where: { jobId, status: 'QUEUED' },
    include: { ioc: true },
    take: chunkSize,
    orderBy: { createdAt: 'asc' },
  });

  const now = new Date();
  let pausedFor429 = false;

  // Dispatch up to 1 IOC per distinct authorized key lane concurrently
  await Promise.all(
    queuedItems.map(async (item, idx) => {
      const rec = item.ioc;
      if (isAttackTechniqueIoc(rec.normalizedValue)) {
        await prisma.vtScanJobItem.update({
          where: { id: item.id },
          data: { status: 'SKIPPED', error: 'ATT&CK TTP excluded' },
        });
        return;
      }

      if (rec.cachedUntil && rec.cachedUntil > now && rec.verdict !== 'PENDING' && rec.verdict !== 'ERROR') {
        await prisma.vtScanJobItem.update({
          where: { id: item.id },
          data: { status: 'COMPLETED' },
        });
        return;
      }

      const apiKey = keys.length > 0 ? keys[idx % keys.length] : undefined;

      const vtRes = await lookupIocOnVirusTotal(
        rec.iocType as VtIocType,
        rec.normalizedValue,
        {
          apiKey,
          requestsPerMinutePerKey: settings.requestsPerMinutePerKey,
          urlLookupEnabled: settings.urlLookupEnabled,
        }
      );

      if (vtRes.rateLimited) {
        pausedFor429 = true;
        return;
      }

      const cachedUntil = new Date(Date.now() + settings.cacheTtlHours * 3600 * 1000);
      await prisma.vtIocRecord.update({
        where: { id: rec.id },
        data: {
          verdict: vtRes.verdict,
          maliciousCount: vtRes.malicious,
          suspiciousCount: vtRes.suspicious,
          harmlessCount: vtRes.harmless,
          undetectedCount: vtRes.undetected,
          timeoutCount: vtRes.timeout,
          failureCount: vtRes.failure,
          totalEngines: vtRes.totalEngines,
          vtReportUrl: vtRes.vtReportUrl || null,
          vtJson: vtRes.error ? JSON.stringify({ error: vtRes.error }) : JSON.stringify(vtRes.raw || {}),
          scannedAt: new Date(),
          cachedUntil,
        },
      });

      await prisma.vtScanJobItem.update({
        where: { id: item.id },
        data: {
          status: vtRes.verdict === 'ERROR' ? 'FAILED' : 'COMPLETED',
          error: vtRes.error || null,
        },
      });
    })
  );

  const allItems = await prisma.vtScanJobItem.findMany({
    where: { jobId },
    include: { ioc: true },
  });

  const completedCount = allItems.filter((i) => i.status === 'COMPLETED' || i.status === 'SKIPPED').length;
  const failedCount = allItems.filter((i) => i.status === 'FAILED').length;
  const remainingCount = allItems.filter((i) => i.status === 'QUEUED').length;

  let nextStatus = 'RUNNING';
  let pausedReason: string | null = null;
  let nextResumeAt: Date | null = null;
  if (pausedFor429) {
    nextStatus = 'PAUSED';
    pausedReason = 'VirusTotal rate limit (HTTP 429) reached. Will auto-resume after quota reset.';
    nextResumeAt = new Date(Date.now() + 15 * 60 * 1000);
  } else if (remainingCount === 0) {
    if (failedCount > 0 && completedCount === 0) nextStatus = 'FAILED';
    else if (failedCount > 0) nextStatus = 'PARTIALLY_COMPLETED';
    else nextStatus = 'COMPLETED';
  }

  let completionEmailSentAt = job.completionEmailSentAt;
  if (
    (nextStatus === 'COMPLETED' || nextStatus === 'PARTIALLY_COMPLETED') &&
    job.requesterEmail &&
    !job.completionEmailSentAt
  ) {
    try {
      const appUrl = process.env.NEXT_PUBLIC_APP_URL || 'https://threatledger.vercel.app';
      await sendEmail({
        to: job.requesterEmail,
        templateType: 'VT_SCAN_COMPLETED',
        subject: `[ThreatLedger] VirusTotal IOC Scan ${nextStatus === 'COMPLETED' ? 'Completed' : 'Partially Completed'} (${completedCount}/${allItems.length})`,
        html: `<div style="font-family:sans-serif;background:#0a101f;color:#e2e8f0;padding:24px;border-radius:12px;">
          <h2 style="color:#10b981;margin-top:0;">VirusTotal IOC Scan Finished</h2>
          <p>Hi ${job.requesterName || 'Analyst'},</p>
          <p>Your VirusTotal IOC scan job has finished with status <strong>${nextStatus}</strong>.</p>
          <ul>
            <li><strong>Total IOCs:</strong> ${allItems.length}</li>
            <li><strong>Completed:</strong> ${completedCount}</li>
            <li><strong>Failed:</strong> ${failedCount}</li>
          </ul>
          <p><a href="${appUrl}/ioc-scanner" style="color:#10b981;font-weight:bold;">Open IOC Scanner in ThreatLedger</a></p>
        </div>`,
      });
      completionEmailSentAt = new Date();
    } catch (mailErr) {
      console.error('[VT Scan Completion Email Error]:', mailErr);
    }
  }

  const updatedJob = await prisma.vtScanJob.update({
    where: { id: jobId },
    data: {
      status: nextStatus,
      completedItems: completedCount,
      failedItems: failedCount,
      pausedReason,
      nextResumeAt,
      completionEmailSentAt,
    },
  });

  return { job: updatedJob, results: allItems.map((i) => i.ioc) };
}

export async function POST(req: NextRequest) {
  try {
    const user = await requireAuth(UserRole.ANALYST);
    const body = await req.json();
    const iocIds = Array.isArray(body?.iocIds) ? body.iocIds.map(String) : [];

    if (iocIds.length === 0) {
      return NextResponse.json({ error: 'No IOCs selected to scan.' }, { status: 400 });
    }

    const records = await prisma.vtIocRecord.findMany({
      where: { id: { in: iocIds } },
    });
    const scannable = records.filter((r) => !isAttackTechniqueIoc(r.normalizedValue));

    if (scannable.length === 0) {
      return NextResponse.json({ error: 'No valid scannable IOCs remaining.' }, { status: 400 });
    }

    const job = await prisma.vtScanJob.create({
      data: {
        status: 'QUEUED',
        totalItems: scannable.length,
        requesterEmail: user.email,
        requesterName: user.fullName,
        createdById: user.profileId || user.id,
        items: {
          create: scannable.map((r) => ({
            iocId: r.id,
            status: 'QUEUED',
          })),
        },
      },
    });

    const outcome = await processJobChunk(job.id);

    await recordAuditLog({
      actorId: user.profileId || user.id,
      actorEmail: user.email,
      actorName: user.fullName,
      action: 'VT_IOC_SCAN',
      targetType: 'VtScanJob',
      targetId: job.id,
      afterJson: { totalItems: scannable.length, status: outcome.job?.status },
    });

    return NextResponse.json(outcome);
  } catch (error: any) {
    if (error.message === 'UNAUTHORIZED') {
      return NextResponse.json({ error: 'Authentication required' }, { status: 401 });
    }
    if (error.message === 'FORBIDDEN') {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }
    console.error('[VT Scan POST Error]:', error);
    return NextResponse.json({ error: 'Failed to start VirusTotal scan job' }, { status: 500 });
  }
}

export async function GET(req: NextRequest) {
  try {
    await requireAuth(UserRole.ANALYST);
    const jobId = req.nextUrl.searchParams.get('jobId');

    const targetJob = jobId
      ? await prisma.vtScanJob.findUnique({ where: { id: jobId } })
      : await prisma.vtScanJob.findFirst({ orderBy: { createdAt: 'desc' } });

    if (!targetJob) {
      return NextResponse.json({ job: null, results: [] });
    }

    const outcome = await processJobChunk(targetJob.id);
    return NextResponse.json(outcome);
  } catch (error: any) {
    if (error.message === 'UNAUTHORIZED') {
      return NextResponse.json({ error: 'Authentication required' }, { status: 401 });
    }
    return NextResponse.json({ error: 'Failed to poll scan job' }, { status: 500 });
  }
}

export async function PATCH(req: NextRequest) {
  try {
    await requireAuth(UserRole.ANALYST);
    const body = await req.json();
    const jobId = String(body?.jobId || '');
    const action = String(body?.action || '').toUpperCase();

    if (!jobId || !['RESUME', 'CANCEL'].includes(action)) {
      return NextResponse.json({ error: 'Invalid jobId or action' }, { status: 400 });
    }

    const job = await prisma.vtScanJob.update({
      where: { id: jobId },
      data: {
        status: action === 'CANCEL' ? 'CANCELLED' : 'QUEUED',
        pausedReason: null,
      },
    });

    return NextResponse.json({ job });
  } catch (error: any) {
    if (error.message === 'UNAUTHORIZED') {
      return NextResponse.json({ error: 'Authentication required' }, { status: 401 });
    }
    return NextResponse.json({ error: 'Failed to update scan job' }, { status: 500 });
  }
}
