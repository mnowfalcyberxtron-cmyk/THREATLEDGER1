import { NextRequest, NextResponse, after } from 'next/server';
import prisma from '@/lib/prisma';
import { requireAuth } from '@/lib/auth';
import { recordAuditLog } from '@/lib/audit';
import { UserRole } from '@prisma/client';
import { isAttackTechniqueIoc } from '@/lib/vt/extractor';
import { getAuthorizedVtKeyLanes } from '@/lib/vt/client';
import { processJobLoop, processJobWave, TERMINAL_JOB_STATUSES } from '@/lib/vt/job-runner';

export const maxDuration = 300;
const INSERT_CHUNK_SIZE = 500;

function kickBackgroundRunner(jobId: string, origin: string) {
  after(async () => {
    try {
      const loopOutcome = await processJobLoop(jobId, { maxTotalMs: 240_000 });
      const status = loopOutcome.job?.status;
      if (status && !TERMINAL_JOB_STATUSES.has(status) && status !== 'PAUSED') {
        const baseUrl = process.env.NEXT_PUBLIC_APP_URL || origin;
        const headers: Record<string, string> = { 'x-vt-relay-hop': '1' };
        const cronSecret = process.env.CRON_SECRET?.trim();
        if (cronSecret) headers.authorization = `Bearer ${cronSecret}`;
        await fetch(`${baseUrl.replace(/\/$/, '')}/api/vt/cron`, {
          method: 'GET',
          headers,
          signal: AbortSignal.timeout(5000),
        }).catch(() => {});
      }
    } catch (err) {
      console.error('[VT Background Runner Error]:', err);
    }
  });
}

export async function POST(req: NextRequest) {
  try {
    const user = await requireAuth(UserRole.ANALYST);
    const body = await req.json();

    const scanAll = body?.scanAll === true;
    const iocIds = Array.isArray(body?.iocIds) ? body.iocIds.map(String) : [];
    const excludedIds = Array.isArray(body?.excludedIds) ? body.excludedIds.map(String) : [];
    const iocType = body?.iocType ? String(body.iocType).toLowerCase() : '';
    const iocCategory = body?.iocCategory ? String(body.iocCategory) : '';

    let records: Array<{ id: string; normalizedValue: string }> = [];

    if (scanAll) {
      const where: any = {};
      if (iocType && iocType !== 'all') where.iocType = iocType;
      if (iocCategory && iocCategory.toLowerCase() !== 'all') {
        if (iocCategory === '__uncategorized__') where.iocCategory = null;
        else where.iocCategory = iocCategory;
      }
      if (excludedIds.length > 0) {
        where.id = { notIn: excludedIds };
      }
      records = await prisma.vtIocRecord.findMany({
        where,
        select: { id: true, normalizedValue: true },
        orderBy: [{ verdict: 'asc' }, { updatedAt: 'desc' }],
      });
    } else {
      if (iocIds.length === 0) {
        return NextResponse.json({ error: 'No IOCs selected to scan.' }, { status: 400 });
      }
      records = await prisma.vtIocRecord.findMany({
        where: { id: { in: iocIds } },
        select: { id: true, normalizedValue: true },
      });
    }

    const scannable = records.filter((r) => !isAttackTechniqueIoc(r.normalizedValue));
    if (scannable.length === 0) {
      return NextResponse.json({ error: 'No valid scannable IOCs remaining.' }, { status: 400 });
    }

    const lanes = getAuthorizedVtKeyLanes();
    const keyCount = Math.max(1, lanes.length);
    // Clean batch sizing aligned to key lanes (max 500 per batch, or 50 per key)
    const requestedBatchSize = Number(body?.batchSize || 0);
    const batchSize =
      requestedBatchSize >= 10 && requestedBatchSize <= 1000
        ? requestedBatchSize
        : Math.min(500, Math.max(50, keyCount * 50));
    const totalBatches = Math.ceil(scannable.length / batchSize);

    const job = await prisma.vtScanJob.create({
      data: {
        status: 'QUEUED',
        totalItems: scannable.length,
        batchSize,
        totalBatches,
        completedBatches: 0,
        currentBatch: 1,
        activeKeyCount: lanes.length,
        requesterEmail: user.email,
        requesterName: user.fullName,
        createdById: user.profileId || user.id,
      },
    });

    // Bulk insert job items in chunks of 500 (handles 10k+ IOCs in ~2s)
    for (let i = 0; i < scannable.length; i += INSERT_CHUNK_SIZE) {
      const slice = scannable.slice(i, i + INSERT_CHUNK_SIZE);
      await prisma.vtScanJobItem.createMany({
        data: slice.map((r, offset) => ({
          jobId: job.id,
          iocId: r.id,
          batchNumber: Math.floor((i + offset) / batchSize) + 1,
          status: 'QUEUED',
        })),
        skipDuplicates: true,
      });
    }

    const outcome = await processJobWave(job.id);

    // Keep scanning in the background even if the analyst closes the browser
    if (outcome.job && !TERMINAL_JOB_STATUSES.has(outcome.job.status) && outcome.job.status !== 'PAUSED') {
      kickBackgroundRunner(job.id, req.nextUrl.origin);
    }

    await recordAuditLog({
      actorId: user.profileId || user.id,
      actorEmail: user.email,
      actorName: user.fullName,
      action: 'VT_IOC_SCAN',
      targetType: 'VtScanJob',
      targetId: job.id,
      afterJson: {
        totalItems: scannable.length,
        batchSize,
        totalBatches,
        keyCount: lanes.length,
        status: outcome.job?.status,
      },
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
    return NextResponse.json(
      { error: `Failed to start VirusTotal scan job: ${error?.message || 'Unexpected error'}` },
      { status: 500 }
    );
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
      return NextResponse.json({ job: null, results: [], batches: [], keyStates: [] });
    }

    const outcome = await processJobWave(targetJob.id);
    return NextResponse.json(outcome);
  } catch (error: any) {
    if (error.message === 'UNAUTHORIZED') {
      return NextResponse.json({ error: 'Authentication required' }, { status: 401 });
    }
    console.error('[VT Scan GET Error]:', error);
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

    const existing = await prisma.vtScanJob.findUnique({ where: { id: jobId } });
    if (!existing) {
      return NextResponse.json({ error: 'Job not found' }, { status: 404 });
    }

    const job = await prisma.vtScanJob.update({
      where: { id: jobId },
      data: {
        status: action === 'CANCEL' ? 'CANCELLED' : 'QUEUED',
        pausedReason: null,
        nextResumeAt: null,
        // Clear expired cooldowns on manual resume
        keyStateJson: action === 'RESUME' ? null : existing.keyStateJson,
      },
    });

    if (action === 'RESUME') {
      kickBackgroundRunner(job.id, req.nextUrl.origin);
    }

    return NextResponse.json({ job });
  } catch (error: any) {
    if (error.message === 'UNAUTHORIZED') {
      return NextResponse.json({ error: 'Authentication required' }, { status: 401 });
    }
    console.error('[VT Scan PATCH Error]:', error);
    return NextResponse.json({ error: 'Failed to update scan job' }, { status: 500 });
  }
}
