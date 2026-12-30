import { NextRequest, NextResponse } from 'next/server';
import prisma from '@/lib/prisma';
import { requireAuth } from '@/lib/auth';
import { recordAuditLog } from '@/lib/audit';
import { UserRole } from '@prisma/client';
import { isAttackTechniqueIoc } from '@/lib/vt/extractor';
import { buildVtAllZipBuffer, buildVtCsv, buildVtXlsxBuffer } from '@/lib/vt/export';

export const maxDuration = 60;

export async function POST(req: NextRequest) {
  try {
    const user = await requireAuth(UserRole.ANALYST);
    const body = await req.json();

    const format = body?.format === 'xlsx' ? 'xlsx' : body?.format === 'zip' ? 'zip' : 'csv';
    const scope = body?.scope === 'selected' ? 'selected' : 'all';
    const iocType = (body?.iocType || body?.category)
      ? String(body.iocType || body.category).toLowerCase()
      : null;
    const iocCategory = body?.iocCategory ? String(body.iocCategory) : null;
    const iocIds = Array.isArray(body?.iocIds) ? body.iocIds.map(String) : [];

    const where: any = {};
    if (scope === 'selected') {
      if (iocIds.length === 0) {
        return NextResponse.json({ error: 'No rows selected for export.' }, { status: 400 });
      }
      where.id = { in: iocIds };
    }
    if (iocType && iocType !== 'all') {
      where.iocType = iocType;
    }
    if (iocCategory && iocCategory.toLowerCase() !== 'all') {
      if (iocCategory === '__uncategorized__') where.iocCategory = null;
      else where.iocCategory = iocCategory;
    }

    const rows = await prisma.vtIocRecord.findMany({
      where,
      orderBy: [{ iocCategory: 'asc' }, { iocType: 'asc' }, { updatedAt: 'desc' }],
    });

    const filtered = rows.filter((r) => !isAttackTechniqueIoc(r.normalizedValue));

    await recordAuditLog({
      actorId: user.profileId || user.id,
      actorEmail: user.email,
      actorName: user.fullName,
      action: 'VT_IOC_EXPORT',
      targetType: 'VtIocRecord',
      afterJson: {
        format,
        scope,
        iocType: iocType || 'all',
        iocCategory: iocCategory || 'all',
        rowCount: filtered.length,
      },
    });

    if (format === 'zip') {
      const zipBuf = await buildVtAllZipBuffer(filtered);
      return new NextResponse(new Uint8Array(zipBuf), {
        status: 200,
        headers: {
          'Content-Type': 'application/zip',
          'Content-Disposition': `attachment; filename="threatledger-vt-iocs-${scope}.zip"`,
        },
      });
    }

    if (format === 'xlsx') {
      const buf = buildVtXlsxBuffer(filtered);
      return new NextResponse(new Uint8Array(buf), {
        status: 200,
        headers: {
          'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          'Content-Disposition': `attachment; filename="threatledger-vt-iocs-${scope}.xlsx"`,
        },
      });
    }

    const csv = buildVtCsv(filtered);
    return new NextResponse(csv, {
      status: 200,
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="threatledger-vt-iocs-${scope}.csv"`,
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
