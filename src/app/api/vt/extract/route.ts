import { NextRequest, NextResponse } from 'next/server';
import prisma from '@/lib/prisma';
import { requireAuth } from '@/lib/auth';
import { recordAuditLog } from '@/lib/audit';
import { UserRole } from '@prisma/client';
import {
  extractIocsFromText,
  extractTextFromUploadedBuffer,
  isAttackTechniqueIoc,
} from '@/lib/vt/extractor';

export async function GET() {
  try {
    await requireAuth(UserRole.ANALYST);
    const rows = await prisma.vtIocRecord.findMany({
      orderBy: { updatedAt: 'desc' },
      take: 500,
    });
    // Exclude any legacy stored MITRE ATT&CK TTP candidates
    const filtered = rows.filter((r) => !isAttackTechniqueIoc(r.normalizedValue));
    return NextResponse.json({ iocs: filtered });
  } catch (error: any) {
    if (error.message === 'UNAUTHORIZED') {
      return NextResponse.json({ error: 'Authentication required' }, { status: 401 });
    }
    if (error.message === 'FORBIDDEN') {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }
    return NextResponse.json({ error: 'Failed to load IOC records' }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const user = await requireAuth(UserRole.ANALYST);
    const contentType = req.headers.get('content-type') || '';

    let rawText = '';
    let sourceName = 'pasted-text';

    if (contentType.includes('multipart/form-data')) {
      const formData = await req.formData();
      const file = formData.get('file') as File | null;
      const pasted = formData.get('text') as string | null;
      if (file) {
        sourceName = file.name || 'uploaded-file';
        const arrayBuffer = await file.arrayBuffer();
        const buffer = Buffer.from(arrayBuffer);
        // Parse original file strictly in memory and discard buffer
        rawText += (await extractTextFromUploadedBuffer(sourceName, buffer)) + '\n';
      }
      if (pasted) {
        rawText += pasted;
      }
    } else {
      const body = await req.json();
      rawText = String(body?.text || '');
      sourceName = String(body?.sourceName || 'pasted-text').slice(0, 120);
    }

    if (!rawText.trim()) {
      return NextResponse.json({ error: 'Please upload a file or paste report text.' }, { status: 400 });
    }

    const extracted = extractIocsFromText(rawText);
    const saved = [];

    for (const item of extracted) {
      const record = await prisma.vtIocRecord.upsert({
        where: {
          iocType_normalizedValue: {
            iocType: item.iocType,
            normalizedValue: item.normalizedValue,
          },
        },
        update: {
          originalValue: item.originalValue,
          sourceName,
        },
        create: {
          iocType: item.iocType,
          normalizedValue: item.normalizedValue,
          originalValue: item.originalValue,
          sourceName,
          verdict: 'PENDING',
          createdById: user.profileId || user.id,
        },
      });
      saved.push(record);
    }

    await recordAuditLog({
      actorId: user.profileId || user.id,
      actorEmail: user.email,
      actorName: user.fullName,
      action: 'VT_IOC_EXTRACT',
      targetType: 'VtIocRecord',
      afterJson: { sourceName, extractedCount: saved.length },
    });

    return NextResponse.json({
      extractedCount: saved.length,
      iocs: saved,
    });
  } catch (error: any) {
    if (error.message === 'UNAUTHORIZED') {
      return NextResponse.json({ error: 'Authentication required' }, { status: 401 });
    }
    if (error.message === 'FORBIDDEN') {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }
    console.error('[VT Extract Error]:', error);
    return NextResponse.json({ error: 'Failed to extract IOCs' }, { status: 500 });
  }
}

export async function DELETE(req: NextRequest) {
  try {
    const user = await requireAuth(UserRole.ANALYST);
    const clearAll = req.nextUrl.searchParams.get('all') === 'true';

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
      afterJson: { iocType: deleted.iocType, normalizedValue: deleted.normalizedValue },
    });

    return NextResponse.json({ deleted: true, id });
  } catch (error: any) {
    if (error.message === 'UNAUTHORIZED') {
      return NextResponse.json({ error: 'Authentication required' }, { status: 401 });
    }
    if (error.message === 'FORBIDDEN') {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }
    return NextResponse.json({ error: 'Failed to delete IOC record' }, { status: 500 });
  }
}
