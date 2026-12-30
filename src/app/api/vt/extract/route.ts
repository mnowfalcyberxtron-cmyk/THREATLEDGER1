import { NextRequest, NextResponse } from 'next/server';
import prisma from '@/lib/prisma';
import { requireAuth } from '@/lib/auth';
import { recordAuditLog } from '@/lib/audit';
import { UserRole } from '@prisma/client';
import {
  ExtractedIoc,
  extractIocsFromText,
  extractIocsFromUploadedBuffer,
  isAttackTechniqueIoc,
} from '@/lib/vt/extractor';

export const maxDuration = 60;
const INSERT_CHUNK_SIZE = 500;
const DEFAULT_PAGE_LIMIT = 200;
const MAX_PAGE_LIMIT = 500;

export async function GET(req: NextRequest) {
  try {
    await requireAuth(UserRole.ANALYST);
    const sp = req.nextUrl.searchParams;
    const page = Math.max(1, Number(sp.get('page') || 1));
    const limit = Math.min(MAX_PAGE_LIMIT, Math.max(1, Number(sp.get('limit') || DEFAULT_PAGE_LIMIT)));
    const iocType = sp.get('iocType')?.trim().toLowerCase() || '';
    const iocCategory = sp.get('iocCategory')?.trim() || '';
    const verdict = sp.get('verdict')?.trim().toUpperCase() || '';
    const search = sp.get('search')?.trim() || '';

    const where: any = {};
    if (iocType && iocType !== 'all') where.iocType = iocType;
    if (iocCategory && iocCategory.toLowerCase() !== 'all') {
      if (iocCategory === '__uncategorized__') where.iocCategory = null;
      else where.iocCategory = iocCategory;
    }
    if (verdict && verdict !== 'ALL') where.verdict = verdict;
    if (search) {
      where.OR = [
        { normalizedValue: { contains: search, mode: 'insensitive' } },
        { iocCategory: { contains: search, mode: 'insensitive' } },
        { sourceName: { contains: search, mode: 'insensitive' } },
      ];
    }

    const [rows, totalCount, typeGroups, categoryGroups, verdictGroups] = await Promise.all([
      prisma.vtIocRecord.findMany({
        where,
        orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }],
        skip: (page - 1) * limit,
        take: limit,
        select: {
          id: true,
          iocType: true,
          iocCategory: true,
          normalizedValue: true,
          originalValue: true,
          sourceName: true,
          verdict: true,
          maliciousCount: true,
          suspiciousCount: true,
          harmlessCount: true,
          undetectedCount: true,
          timeoutCount: true,
          failureCount: true,
          totalEngines: true,
          vtReportUrl: true,
          scannedAt: true,
        },
      }),
      prisma.vtIocRecord.count({ where }),
      prisma.vtIocRecord.groupBy({
        by: ['iocType'],
        _count: { _all: true },
      }),
      prisma.vtIocRecord.groupBy({
        by: ['iocCategory', 'verdict'],
        _count: { _all: true },
      }),
      prisma.vtIocRecord.groupBy({
        by: ['verdict'],
        _count: { _all: true },
      }),
    ]);

    const filtered = rows.filter((r) => !isAttackTechniqueIoc(r.normalizedValue));

    const typeCounts: Record<string, number> = {};
    for (const g of typeGroups) {
      typeCounts[g.iocType] = g._count._all;
    }

    const verdictCounts: Record<string, number> = {};
    for (const g of verdictGroups) {
      verdictCounts[g.verdict] = g._count._all;
    }

    const categoryMap = new Map<
      string,
      { category: string; total: number; malicious: number; suspicious: number; harmless: number; undetected: number; pending: number; error: number }
    >();
    for (const g of categoryGroups) {
      const label = g.iocCategory || 'Uncategorized';
      if (!categoryMap.has(label)) {
        categoryMap.set(label, {
          category: label,
          total: 0,
          malicious: 0,
          suspicious: 0,
          harmless: 0,
          undetected: 0,
          pending: 0,
          error: 0,
        });
      }
      const entry = categoryMap.get(label)!;
      const n = g._count._all;
      entry.total += n;
      if (g.verdict === 'MALICIOUS') entry.malicious += n;
      else if (g.verdict === 'SUSPICIOUS') entry.suspicious += n;
      else if (g.verdict === 'HARMLESS') entry.harmless += n;
      else if (g.verdict === 'UNDETECTED') entry.undetected += n;
      else if (g.verdict === 'PENDING') entry.pending += n;
      else entry.error += n;
    }

    const categorySummary = Array.from(categoryMap.values()).sort((a, b) => b.total - a.total);
    const totalAll = Object.values(typeCounts).reduce((a, b) => a + b, 0);

    return NextResponse.json({
      iocs: filtered,
      totalCount,
      totalAll,
      page,
      limit,
      totalPages: Math.max(1, Math.ceil(totalCount / limit)),
      typeCounts,
      verdictCounts,
      categorySummary,
    });
  } catch (error: any) {
    if (error.message === 'UNAUTHORIZED') {
      return NextResponse.json({ error: 'Authentication required' }, { status: 401 });
    }
    if (error.message === 'FORBIDDEN') {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }
    console.error('[VT Extract GET Error]:', error);
    return NextResponse.json({ error: 'Failed to load IOC records' }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const user = await requireAuth(UserRole.ANALYST);
    const contentType = req.headers.get('content-type') || '';

    const merged = new Map<string, ExtractedIoc>();
    const addMerged = (item: ExtractedIoc) => {
      if (isAttackTechniqueIoc(item.normalizedValue)) return;
      const key = `${item.iocType}:${item.normalizedValue}`;
      const existing = merged.get(key);
      if (existing) {
        if (!existing.iocCategory && item.iocCategory) {
          existing.iocCategory = item.iocCategory;
        }
        return;
      }
      merged.set(key, item);
    };

    let sourceName = 'pasted-text';
    let defaultCategory: string | null = null;
    let hadInput = false;

    if (contentType.includes('multipart/form-data')) {
      const formData = await req.formData();
      const file = formData.get('file') as File | null;
      const pasted = formData.get('text') as string | null;
      const catField = String(formData.get('iocCategory') || '').trim();
      defaultCategory = catField ? catField.slice(0, 100) : null;

      if (file) {
        hadInput = true;
        sourceName = file.name || 'uploaded-file';
        const arrayBuffer = await file.arrayBuffer();
        const buffer = Buffer.from(arrayBuffer);
        // Parse strictly in memory and discard buffer
        const fromFile = await extractIocsFromUploadedBuffer(sourceName, buffer, defaultCategory);
        for (const item of fromFile) addMerged(item);
      }
      if (pasted && pasted.trim()) {
        hadInput = true;
        const fromText = extractIocsFromText(pasted, defaultCategory);
        for (const item of fromText) addMerged(item);
      }
    } else {
      const body = await req.json();
      const rawText = String(body?.text || '');
      sourceName = String(body?.sourceName || 'pasted-text').slice(0, 120);
      const catField = String(body?.iocCategory || '').trim();
      defaultCategory = catField ? catField.slice(0, 100) : null;
      if (rawText.trim()) {
        hadInput = true;
        const fromText = extractIocsFromText(rawText, defaultCategory);
        for (const item of fromText) addMerged(item);
      }
    }

    if (!hadInput) {
      return NextResponse.json({ error: 'Please upload a file or paste report text.' }, { status: 400 });
    }

    const extracted = Array.from(merged.values());
    if (extracted.length === 0) {
      return NextResponse.json({
        extractedCount: 0,
        insertedCount: 0,
        categories: [],
        iocs: [],
        message: 'No valid IOCs found (MITRE ATT&CK TTP IDs and private IPs are excluded).',
      });
    }

    const creatorId = user.profileId || user.id;
    let insertedCount = 0;

    // Bulk insert in chunks of 500 — 10,000 IOCs completes in ~2-4 seconds instead of 300s timeout
    for (let i = 0; i < extracted.length; i += INSERT_CHUNK_SIZE) {
      const chunk = extracted.slice(i, i + INSERT_CHUNK_SIZE);
      const res = await prisma.vtIocRecord.createMany({
        data: chunk.map((item) => ({
          iocType: item.iocType,
          iocCategory: item.iocCategory || null,
          normalizedValue: item.normalizedValue,
          originalValue: item.originalValue,
          sourceName,
          verdict: 'PENDING',
          createdById: creatorId,
        })),
        skipDuplicates: true,
      });
      insertedCount += res.count;
    }

    // Batch-update iocCategory on existing records (grouped by category → 1 query per category, not per row)
    const valuesByCat = new Map<string, Map<string, string[]>>();
    for (const item of extracted) {
      if (!item.iocCategory) continue;
      if (!valuesByCat.has(item.iocCategory)) valuesByCat.set(item.iocCategory, new Map());
      const byType = valuesByCat.get(item.iocCategory)!;
      if (!byType.has(item.iocType)) byType.set(item.iocType, []);
      byType.get(item.iocType)!.push(item.normalizedValue);
    }

    for (const [cat, byType] of valuesByCat.entries()) {
      for (const [type, values] of byType.entries()) {
        for (let i = 0; i < values.length; i += 1000) {
          const slice = values.slice(i, i + 1000);
          await prisma.vtIocRecord.updateMany({
            where: {
              iocType: type,
              normalizedValue: { in: slice },
              OR: [{ iocCategory: null }, { iocCategory: { not: cat } }],
            },
            data: { iocCategory: cat },
          });
        }
      }
    }

    const distinctCategories = Array.from(
      new Set(extracted.map((x) => x.iocCategory).filter((x): x is string => Boolean(x)))
    );

    await recordAuditLog({
      actorId: creatorId,
      actorEmail: user.email,
      actorName: user.fullName,
      action: 'VT_IOC_EXTRACT',
      targetType: 'VtIocRecord',
      afterJson: {
        sourceName,
        extractedCount: extracted.length,
        insertedCount,
        categories: distinctCategories,
      },
    });

    // Return a bounded preview slice so large 10k uploads never exceed Vercel's 4.5MB response limit
    const preview = await prisma.vtIocRecord.findMany({
      orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }],
      take: DEFAULT_PAGE_LIMIT,
      select: {
        id: true,
        iocType: true,
        iocCategory: true,
        normalizedValue: true,
        originalValue: true,
        sourceName: true,
        verdict: true,
        maliciousCount: true,
        suspiciousCount: true,
        harmlessCount: true,
        undetectedCount: true,
        timeoutCount: true,
        failureCount: true,
        totalEngines: true,
        vtReportUrl: true,
        scannedAt: true,
      },
    });

    return NextResponse.json({
      extractedCount: extracted.length,
      insertedCount,
      categories: distinctCategories,
      iocs: preview,
    });
  } catch (error: any) {
    if (error.message === 'UNAUTHORIZED') {
      return NextResponse.json({ error: 'Authentication required' }, { status: 401 });
    }
    if (error.message === 'FORBIDDEN') {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }
    console.error('[VT Extract POST Error]:', error);
    return NextResponse.json(
      { error: `Failed to extract IOCs: ${error?.message || 'Unexpected server error'}` },
      { status: 500 }
    );
  }
}

export async function DELETE(req: NextRequest) {
  try {
    const user = await requireAuth(UserRole.ANALYST);
    const clearAll = req.nextUrl.searchParams.get('all') === 'true';
    const category = req.nextUrl.searchParams.get('category')?.trim();

    if (clearAll) {
      const res = await prisma.vtIocRecord.deleteMany({});
      await recordAuditLog({
        actorId: user.profileId || user.id,
        actorEmail: user.email,
        actorName: user.fullName,
        action: 'VT_IOC_CLEAR_ALL',
        targetType: 'VtIocRecord',
        afterJson: { deletedCount: res.count },
      });
      return NextResponse.json({ cleared: true, deletedCount: res.count });
    }

    if (category) {
      const where = category === '__uncategorized__' ? { iocCategory: null } : { iocCategory: category };
      const res = await prisma.vtIocRecord.deleteMany({ where });
      await recordAuditLog({
        actorId: user.profileId || user.id,
        actorEmail: user.email,
        actorName: user.fullName,
        action: 'VT_IOC_CLEAR_CATEGORY',
        targetType: 'VtIocRecord',
        afterJson: { category, deletedCount: res.count },
      });
      return NextResponse.json({ cleared: true, category, deletedCount: res.count });
    }

    const id = req.nextUrl.searchParams.get('id');
    if (!id) {
      return NextResponse.json({ error: 'IOC id is required' }, { status: 400 });
    }

    const deleted = await prisma.vtIocRecord.delete({
      where: { id },
    });

    await recordAuditLog({
      actorId: user.profileId || user.id,
      actorEmail: user.email,
      actorName: user.fullName,
      action: 'VT_IOC_DELETE',
      targetType: 'VtIocRecord',
      targetId: id,
      afterJson: {
        iocType: deleted.iocType,
        iocCategory: deleted.iocCategory,
        normalizedValue: deleted.normalizedValue,
      },
    });

    return NextResponse.json({ deleted: true, id });
  } catch (error: any) {
    if (error.message === 'UNAUTHORIZED') {
      return NextResponse.json({ error: 'Authentication required' }, { status: 401 });
    }
    if (error.message === 'FORBIDDEN') {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }
    console.error('[VT Extract DELETE Error]:', error);
    return NextResponse.json({ error: 'Failed to delete IOC record' }, { status: 500 });
  }
}
