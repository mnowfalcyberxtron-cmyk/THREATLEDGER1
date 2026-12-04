import { NextRequest, NextResponse } from 'next/server';
import prisma from '@/lib/prisma';
import { requireAuth } from '@/lib/auth';
import { recordAuditLog } from '@/lib/audit';
import { UserRole } from '@prisma/client';
import { isAttackTechniqueIoc, VtIocType } from '@/lib/vt/extractor';
import { getAuthorizedVtKeys, lookupIocOnVirusTotal } from '@/lib/vt/client';

export const maxDuration = 60;

export async function POST(req: NextRequest) {
  try {
    const user = await requireAuth(UserRole.ANALYST);
    const body = await req.json();
    const iocIds = Array.isArray(body?.iocIds) ? body.iocIds.map(String) : [];

    if (iocIds.length === 0) {
      return NextResponse.json({ error: 'No IOCs selected to scan.' }, { status: 400 });
    }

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

    const records = await prisma.vtIocRecord.findMany({
      where: { id: { in: iocIds } },
    });

    // Strictly exclude any MITRE ATT&CK TTP IDs
    const scannable = records.filter((r) => !isAttackTechniqueIoc(r.normalizedValue));
    const keys = getAuthorizedVtKeys();
    const now = new Date();
    const updatedResults = [];

    let keyCursor = 0;

    for (const rec of scannable) {
      // Reuse valid cache within TTL
      if (rec.cachedUntil && rec.cachedUntil > now && rec.verdict !== 'PENDING' && rec.verdict !== 'ERROR') {
        updatedResults.push(rec);
        continue;
      }

      const apiKey = keys.length > 0 ? keys[keyCursor % keys.length] : undefined;
      keyCursor++;

      const vtRes = await lookupIocOnVirusTotal(
        rec.iocType as VtIocType,
        rec.normalizedValue,
        {
          apiKey,
          requestsPerMinutePerKey: settings.requestsPerMinutePerKey,
          urlLookupEnabled: settings.urlLookupEnabled,
        }
      );

      const cachedUntil = new Date(Date.now() + settings.cacheTtlHours * 3600 * 1000);
      const updated = await prisma.vtIocRecord.update({
        where: { id: rec.id },
        data: {
          verdict: vtRes.verdict,
          maliciousCount: vtRes.malicious,
          suspiciousCount: vtRes.suspicious,
          harmlessCount: vtRes.harmless,
          undetectedCount: vtRes.undetected,
          totalEngines: vtRes.totalEngines,
          vtJson: vtRes.error ? JSON.stringify({ error: vtRes.error }) : JSON.stringify(vtRes.raw || {}),
          scannedAt: new Date(),
          cachedUntil,
        },
      });
      updatedResults.push(updated);
    }

    await recordAuditLog({
      actorId: user.profileId || user.id,
      actorEmail: user.email,
      actorName: user.fullName,
      action: 'VT_IOC_SCAN',
      targetType: 'VtIocRecord',
      afterJson: { scannedCount: updatedResults.length },
    });

    return NextResponse.json({
      scannedCount: updatedResults.length,
      results: updatedResults,
    });
  } catch (error: any) {
    if (error.message === 'UNAUTHORIZED') {
      return NextResponse.json({ error: 'Authentication required' }, { status: 401 });
    }
    if (error.message === 'FORBIDDEN') {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }
    console.error('[VT Scan Error]:', error);
    return NextResponse.json({ error: 'Failed to scan IOCs on VirusTotal' }, { status: 500 });
  }
}
