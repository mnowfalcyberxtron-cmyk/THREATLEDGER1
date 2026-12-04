import { NextRequest, NextResponse } from 'next/server';
import prisma from '@/lib/prisma';
import { requireAuth } from '@/lib/auth';
import { recordAuditLog } from '@/lib/audit';
import { UserRole } from '@prisma/client';
import { getVtKeyConfigStatus } from '@/lib/vt/client';

export async function GET() {
  try {
    await requireAuth(UserRole.ANALYST);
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

    return NextResponse.json({
      urlLookupEnabled: settings.urlLookupEnabled,
      cacheTtlHours: settings.cacheTtlHours,
      requestsPerMinutePerKey: settings.requestsPerMinutePerKey,
      keyStatus: getVtKeyConfigStatus(),
    });
  } catch (error: any) {
    if (error.message === 'UNAUTHORIZED') {
      return NextResponse.json({ error: 'Authentication required' }, { status: 401 });
    }
    return NextResponse.json({ error: 'Failed to load VirusTotal settings' }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const user = await requireAuth(UserRole.ADMIN);
    const body = await req.json();

    const urlLookupEnabled =
      typeof body?.urlLookupEnabled === 'boolean' ? body.urlLookupEnabled : true;
    const cacheTtlHours = Math.min(720, Math.max(1, Number(body?.cacheTtlHours || 24)));
    const requestsPerMinutePerKey = Math.min(
      60,
      Math.max(1, Number(body?.requestsPerMinutePerKey || 4))
    );

    const updated = await prisma.vtScanSetting.upsert({
      where: { id: 'default' },
      update: {
        urlLookupEnabled,
        cacheTtlHours,
        requestsPerMinutePerKey,
        updatedById: user.profileId || user.id,
      },
      create: {
        id: 'default',
        urlLookupEnabled,
        cacheTtlHours,
        requestsPerMinutePerKey,
        updatedById: user.profileId || user.id,
      },
    });

    await recordAuditLog({
      actorId: user.profileId || user.id,
      actorEmail: user.email,
      actorName: user.fullName,
      action: 'VT_SETTINGS_UPDATE',
      targetType: 'VtScanSetting',
      afterJson: { urlLookupEnabled, cacheTtlHours, requestsPerMinutePerKey },
    });

    return NextResponse.json({
      urlLookupEnabled: updated.urlLookupEnabled,
      cacheTtlHours: updated.cacheTtlHours,
      requestsPerMinutePerKey: updated.requestsPerMinutePerKey,
      keyStatus: getVtKeyConfigStatus(),
    });
  } catch (error: any) {
    if (error.message === 'UNAUTHORIZED') {
      return NextResponse.json({ error: 'Authentication required' }, { status: 401 });
    }
    if (error.message === 'FORBIDDEN') {
      return NextResponse.json(
        { error: 'Only Admin or Super Admin can modify VirusTotal settings.' },
        { status: 403 }
      );
    }
    return NextResponse.json({ error: 'Failed to update VirusTotal settings' }, { status: 500 });
  }
}
