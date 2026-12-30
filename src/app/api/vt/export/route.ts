import { NextRequest, NextResponse } from 'next/server';
import prisma from '@/lib/prisma';
import { requireAuth } from '@/lib/auth';
import { recordAuditLog } from '@/lib/audit';
import { UserRole } from '@prisma/client';
import { isAttackTechniqueIoc } from '@/lib/vt/extractor';
import { buildVtAllZipBuffer, buildVtCsv, buildVtXlsxBuffer } from '@/lib/vt/export';

export const maxDuration = 60;

const VALID_VERDICTS = new Set([
  'MALICIOUS',
  'SUSPICIOUS',
  'HARMLESS',
  'UNDETECTED',
  'PENDING',
  'ERROR',
  'SKIPPED',
]);

export async function POST(req: NextRequest) {
  try {
    const user = await requireAuth(UserRole.ANALYST);
    const body = await req.json();

    const format = body?.format === 'xlsx' ? 'xlsx' : body?.format === 'zip' ? 'zip' : 'csv';
    const scope = body?.scope === 'selected' ? 'selected' : body?.scope === 'batch' ? 'batch' : 'all';
    const iocType = (body?.iocType || body?.category)
      ? String(body.iocType || body.category).toLowerCase()
      : null;
    const iocCategory = body?.iocCategory ? String(body.iocCategory) : null;
    const rawVerdict = body?.verdict ? String(body.verdict).trim().toUpperCase() : '';
    const verdict = VALID_VERDICTS.has(rawVerdict) ? rawVerdict : null;
    const iocIds = Array.isArray(body?.iocIds) ? body.iocIds.map(String) : [];
    const batchNumber = body?.batchNumber ? Number(body.batchNumber) : null;
    let jobId = body?.jobId ? String(body.jobId) : null;

    const where: any = {};

    if (scope === 'selected') {
      if (iocIds.length === 0) {
        return NextResponse.json({ error: 'No rows selected for export.' }, { status: 400 });
      }
      where.id = { in: iocIds };
    } else if (scope === 'batch') {
      if (!batchNumber || !Number.isInteger(batchNumber) || batchNumber < 1) {
        return NextResponse.json({ error: 'Valid batchNumber is required for batch export.' }, { status: 400 });
      }
      if (!jobId) {
        const latestJob = await prisma.vtScanJob.findFirst({
          orderBy: { createdAt: 'desc' },
          select: { id: true },
        });
        jobId = latestJob?.id || null;
      }
      if (!jobId) {
        return NextResponse.json({ error: 'No scan job found for batch export.' }, { status: 404 });
      }
      where.jobItems = {
        some: {
          jobId,
          batchNumber,
        },
      };
    }

    if (iocType && iocType !== 'all') {
      where.iocType = iocType;
    }
    if (iocCategory && iocCategory.toLowerCase() !== 'all') {
      if (iocCategory === '__uncategorized__') where.iocCategory = null;
      else where.iocCategory = iocCategory;
    }
    if (verdict) {
      where.verdict = verdict;
    }

    const rows = await prisma.vtIocRecord.findMany({
      where,
      orderBy: [{ iocCategory: 'asc' }, { iocType: 'asc' }, { updatedAt: 'desc' }],
    });

    const filtered = rows.filter((r) => !isAttackTechniqueIoc(r.normalizedValue));

    const parts: string[] = ['threatledger-vt-iocs'];
    if (scope === 'batch' && batchNumber) parts.push(`batch-${batchNumber}`);
    else parts.push(scope);
    if (verdict) parts.push(verdict.toLowerCase());
    if (iocCategory && iocCategory.toLowerCase() !== 'all') {
      const slug = iocCategory
        .toLowerCase()
        .replace(/[^a-z0-9_-]+/g, '_')
        .slice(0, 30);
      if (slug) parts.push(slug);
    }
    const baseName = parts.join('-');

    await recordAuditLog({
      actorId: user.profileId || user.id,
      actorEmail: user.email,
      actorName: user.fullName,
      action: 'VT_IOC_EXPORT',
      targetType: 'VtIocRecord',
      afterJson: {
        format,
        scope,
        jobId: scope === 'batch' ? jobId : undefined,
        batchNumber: scope === 'batch' ? batchNumber : undefined,
        iocType: iocType || 'all',
        iocCategory: iocCategory || 'all',
        verdict: verdict || 'ALL',
        rowCount: filtered.length,
      },
    });

    if (format === 'zip') {
      const zipBuf = await buildVtAllZipBuffer(filtered);
      return new NextResponse(new Uint8Array(zipBuf), {
        status: 200,
        headers: {
          'Content-Type': 'application/zip',
          'Content-Disposition': `attachment; filename="${baseName}.zip"`,
        },
      });
    }

    if (format === 'xlsx') {
      const buf = buildVtXlsxBuffer(filtered);
      return new NextResponse(new Uint8Array(buf), {
        status: 200,
        headers: {
          'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          'Content-Disposition': `attachment; filename="${baseName}.xlsx"`,
        },
      });
    }

    const csv = buildVtCsv(filtered);
    return new NextResponse(csv, {
      status: 200,
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="${baseName}.csv"`,
      },
    });
  } catch (error: any) {
    if (error.message === 'UNAUTHORIZED') {
      return NextResponse.json({ error: 'Authentication required' }, { status: 401 });
    }
    console.error('[VT Export Error]:', error);
    return NextResponse.json({ error: 'Failed to export IOCs' }, { status: 500 });
  }
}
