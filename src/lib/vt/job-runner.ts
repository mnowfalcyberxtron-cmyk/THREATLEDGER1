import prisma from '@/lib/prisma';
import { isAttackTechniqueIoc, VtIocType } from '@/lib/vt/extractor';
import { getAuthorizedVtKeyLanes, lookupIocOnVirusTotal } from '@/lib/vt/client';
import { sendEmail } from '@/lib/email/mailer';

export interface KeyLaneState {
  laneId: string;
  status: 'ACTIVE' | 'COOLDOWN' | 'INVALID';
  cooldownUntil: string | null;
  lastHttpStatus: number | null;
  requestsDone: number;
  rateLimitHits: number;
  limitType: 'DAILY' | 'MINUTE' | null;
}

export interface BatchSummaryItem {
  batchNumber: number;
  total: number;
  completed: number;
  failed: number;
  queued: number;
  status: 'QUEUED' | 'RUNNING' | 'COMPLETED' | 'PARTIALLY_COMPLETED' | 'FAILED';
}

export const TERMINAL_JOB_STATUSES = new Set([
  'COMPLETED',
  'PARTIALLY_COMPLETED',
  'FAILED',
  'CANCELLED',
]);

function parseKeyStates(json: string | null, laneIds: string[]): KeyLaneState[] {
  let existing: KeyLaneState[] = [];
  if (json) {
    try {
      const parsed = JSON.parse(json);
      if (Array.isArray(parsed)) existing = parsed;
    } catch {
      existing = [];
    }
  }
  const map = new Map<string, KeyLaneState>(existing.map((k) => [k.laneId, k]));
  const now = Date.now();
  return laneIds.map((laneId) => {
    const prev = map.get(laneId);
    if (prev) {
      if (prev.status === 'COOLDOWN' && prev.cooldownUntil && new Date(prev.cooldownUntil).getTime() <= now) {
        return { ...prev, status: 'ACTIVE', cooldownUntil: null, limitType: null };
      }
      return prev;
    }
    return {
      laneId,
      status: 'ACTIVE',
      cooldownUntil: null,
      lastHttpStatus: null,
      requestsDone: 0,
      rateLimitHits: 0,
      limitType: null,
    };
  });
}

export async function getJobProgressSummary(jobId: string) {
  const [job, statusGroups, batchGroups] = await Promise.all([
    prisma.vtScanJob.findUnique({ where: { id: jobId } }),
    prisma.vtScanJobItem.groupBy({
      by: ['status'],
      where: { jobId },
      _count: { _all: true },
    }),
    prisma.vtScanJobItem.groupBy({
      by: ['batchNumber', 'status'],
      where: { jobId },
      _count: { _all: true },
      orderBy: { batchNumber: 'asc' },
    }),
  ]);

  if (!job) return null;

  let completed = 0;
  let failed = 0;
  let queued = 0;
  for (const g of statusGroups) {
    if (g.status === 'COMPLETED' || g.status === 'SKIPPED') completed += g._count._all;
    else if (g.status === 'FAILED') failed += g._count._all;
    else if (g.status === 'QUEUED') queued += g._count._all;
  }

  const batchMap = new Map<number, BatchSummaryItem>();
  for (const b of batchGroups) {
    if (!batchMap.has(b.batchNumber)) {
      batchMap.set(b.batchNumber, {
        batchNumber: b.batchNumber,
        total: 0,
        completed: 0,
        failed: 0,
        queued: 0,
        status: 'QUEUED',
      });
    }
    const item = batchMap.get(b.batchNumber)!;
    const c = b._count._all;
    item.total += c;
    if (b.status === 'COMPLETED' || b.status === 'SKIPPED') item.completed += c;
    else if (b.status === 'FAILED') item.failed += c;
    else if (b.status === 'QUEUED') item.queued += c;
  }

  const batches = Array.from(batchMap.values())
    .sort((a, b) => a.batchNumber - b.batchNumber)
    .map((b) => {
      if (b.queued === 0) {
        if (b.failed > 0 && b.completed === 0) b.status = 'FAILED';
        else if (b.failed > 0) b.status = 'PARTIALLY_COMPLETED';
        else b.status = 'COMPLETED';
      } else if (b.completed > 0 || b.failed > 0) {
        b.status = 'RUNNING';
      } else {
        b.status = 'QUEUED';
      }
      return b;
    });

  const completedBatches = batches.filter(
    (b) => b.status === 'COMPLETED' || b.status === 'PARTIALLY_COMPLETED' || b.status === 'FAILED'
  ).length;
  const activeBatch =
    batches.find((b) => b.status === 'RUNNING' || b.status === 'QUEUED')?.batchNumber ||
    batches.length ||
    1;

  let keyStates: KeyLaneState[] = [];
  if (job.keyStateJson) {
    try {
      keyStates = JSON.parse(job.keyStateJson);
    } catch {
      keyStates = [];
    }
  }

  return {
    job,
    counts: { total: job.totalItems, completed, failed, queued },
    completedBatches,
    currentBatch: activeBatch,
    batches,
    keyStates,
  };
}

export async function processJobWave(jobId: string, options?: { maxDurationMs?: number }) {
  const deadline = Date.now() + (options?.maxDurationMs ?? 12_000);
  const job = await prisma.vtScanJob.findUnique({ where: { id: jobId } });
  if (!job) return { job: null, results: [], batches: [], keyStates: [] };

  if (TERMINAL_JOB_STATUSES.has(job.status)) {
    const summary = await getJobProgressSummary(jobId);
    return {
      job: summary?.job || job,
      results: [],
      batches: summary?.batches || [],
      keyStates: summary?.keyStates || [],
    };
  }

  // Auto-unpause if nextResumeAt has passed
  if (job.status === 'PAUSED') {
    if (job.nextResumeAt && job.nextResumeAt.getTime() > Date.now()) {
      const summary = await getJobProgressSummary(jobId);
      return {
        job: summary?.job || job,
        results: [],
        batches: summary?.batches || [],
        keyStates: summary?.keyStates || [],
      };
    }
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

  const lanes = getAuthorizedVtKeyLanes();
  const keyStates = parseKeyStates(
    job.keyStateJson,
    lanes.map((l) => l.laneId)
  );
  const keyMap = new Map(lanes.map((l) => [l.laneId, l.apiKey]));
  const stateMap = new Map(keyStates.map((s) => [s.laneId, s]));

  if (lanes.length === 0) {
    const failedJob = await prisma.vtScanJob.update({
      where: { id: jobId },
      data: {
        status: 'FAILED',
        pausedReason: 'No VirusTotal API keys are configured on the server.',
        activeKeyCount: 0,
      },
    });
    const summary = await getJobProgressSummary(jobId);
    return {
      job: failedJob,
      results: [],
      batches: summary?.batches || [],
      keyStates,
    };
  }

  const updatedIocs: any[] = [];
  let minSpacingMs = Math.ceil(60_000 / Math.max(1, settings.requestsPerMinutePerKey || 4));
  // Cap in-request wait so we never time out serverless invocation
  const shouldLoop = Date.now() < deadline - 2000;

  if (shouldLoop) {
    const activeStates = keyStates.filter((s) => s.status === 'ACTIVE');
    const validStates = keyStates.filter((s) => s.status !== 'INVALID');

    if (validStates.length === 0) {
      const failedJob = await prisma.vtScanJob.update({
        where: { id: jobId },
        data: {
          status: 'FAILED',
          pausedReason: 'All configured VirusTotal API keys returned HTTP 401/403 (invalid or disabled).',
          activeKeyCount: 0,
          keyStateJson: JSON.stringify(keyStates),
        },
      });
      const summary = await getJobProgressSummary(jobId);
      return {
        job: failedJob,
        results: [],
        batches: summary?.batches || [],
        keyStates,
      };
    }

    if (activeStates.length === 0) {
      // Every valid key is currently in cooldown → pause job until earliest cooldown ends
      const earliest = validStates
        .map((s) => (s.cooldownUntil ? new Date(s.cooldownUntil).getTime() : Date.now() + 65_000))
        .reduce((a, b) => Math.min(a, b), Infinity);
      const hasDaily = validStates.some((s) => s.limitType === 'DAILY');
      const nextResumeAt = new Date(Number.isFinite(earliest) ? earliest : Date.now() + 65_000);
      const pausedJob = await prisma.vtScanJob.update({
        where: { id: jobId },
        data: {
          status: 'PAUSED',
          pausedReason: hasDaily
            ? `All ${validStates.length} valid VirusTotal key(s) hit daily quota (HTTP 429). Auto-resumes after UTC quota reset.`
            : `All ${validStates.length} valid VirusTotal key(s) hit rate limit (HTTP 429). Auto-resumes shortly.`,
          nextResumeAt,
          activeKeyCount: 0,
          keyStateJson: JSON.stringify(keyStates),
        },
      });
      const summary = await getJobProgressSummary(jobId);
      return {
        job: pausedJob,
        results: [],
        batches: summary?.batches || [],
        keyStates,
      };
    }

    await prisma.vtScanJob.update({
      where: { id: jobId },
      data: { status: 'RUNNING', pausedReason: null, nextResumeAt: null },
    });

    const queuedItems = await prisma.vtScanJobItem.findMany({
      where: { jobId, status: 'QUEUED' },
      include: { ioc: true },
      orderBy: [{ batchNumber: 'asc' }, { createdAt: 'asc' }],
      take: activeStates.length * 2, // fetch extra in case some are cached/skipped
    });

    const now = new Date();
    const toQuery: Array<{ item: (typeof queuedItems)[number]; lane: KeyLaneState }> = [];
    let laneIdx = 0;

    for (const item of queuedItems) {
      const rec = item.ioc;

      if (isAttackTechniqueIoc(rec.normalizedValue)) {
        await prisma.vtScanJobItem.update({
          where: { id: item.id },
          data: { status: 'SKIPPED', error: 'ATT&CK TTP excluded' },
        });
        continue;
      }

      if (
        rec.cachedUntil &&
        rec.cachedUntil > now &&
        rec.verdict !== 'PENDING' &&
        rec.verdict !== 'ERROR'
      ) {
        await prisma.vtScanJobItem.update({
          where: { id: item.id },
          data: { status: 'COMPLETED', keyLane: 'cache' },
        });
        updatedIocs.push(rec);
        continue;
      }

      if (laneIdx < activeStates.length) {
        toQuery.push({ item, lane: activeStates[laneIdx++] });
      }
    }

    // Dispatch up to 1 IOC per active authorized key lane concurrently
    await Promise.all(
      toQuery.map(async ({ item, lane }) => {
        const rec = item.ioc;
        const apiKey = keyMap.get(lane.laneId);
        const vtRes = await lookupIocOnVirusTotal(
          rec.iocType as VtIocType,
          rec.normalizedValue,
          {
            apiKey,
            requestsPerMinutePerKey: settings.requestsPerMinutePerKey,
            urlLookupEnabled: settings.urlLookupEnabled,
          }
        );

        const state = stateMap.get(lane.laneId)!;
        state.lastHttpStatus = vtRes.httpStatus ?? null;

        if (vtRes.keyInvalid) {
          state.status = 'INVALID';
          state.cooldownUntil = null;
          // Leave item QUEUED so a healthy key picks it up next wave
          await prisma.vtScanJobItem.update({
            where: { id: item.id },
            data: { keyLane: lane.laneId, error: vtRes.error || 'Invalid API key' },
          });
          return;
        }

        if (vtRes.rateLimited) {
          const waitMs = vtRes.retryAfterMs || (vtRes.limitType === 'DAILY' ? 3600_000 : 65_000);
          state.status = 'COOLDOWN';
          state.limitType = vtRes.limitType || 'MINUTE';
          state.cooldownUntil = new Date(Date.now() + waitMs).toISOString();
          state.rateLimitHits += 1;
          // Keep item QUEUED so another active key or post-cooldown run processes it
          await prisma.vtScanJobItem.update({
            where: { id: item.id },
            data: { keyLane: lane.laneId, error: vtRes.error || 'HTTP 429 cooldown' },
          });
          return;
        }

        state.requestsDone += 1;
        // Space next wave per key according to requestsPerMinutePerKey
        state.status = 'COOLDOWN';
        state.limitType = 'MINUTE';
        state.cooldownUntil = new Date(Date.now() + minSpacingMs).toISOString();

        const cachedUntil = new Date(Date.now() + settings.cacheTtlHours * 3600 * 1000);
        const updatedRec = await prisma.vtIocRecord.update({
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
            vtJson: vtRes.error
              ? JSON.stringify({ error: vtRes.error })
              : JSON.stringify(vtRes.raw || {}),
            scannedAt: new Date(),
            cachedUntil,
          },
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
        updatedIocs.push(updatedRec);

        await prisma.vtScanJobItem.update({
          where: { id: item.id },
          data: {
            status: vtRes.verdict === 'ERROR' ? 'FAILED' : 'COMPLETED',
            keyLane: lane.laneId,
            error: vtRes.error || null,
          },
        });
      })
    );
  }

  const summary = await getJobProgressSummary(jobId);
  const completedCount = summary?.counts.completed ?? 0;
  const failedCount = summary?.counts.failed ?? 0;
  const remainingCount = summary?.counts.queued ?? 0;

  const validStates = keyStates.filter((s) => s.status !== 'INVALID');
  const activeCount = keyStates.filter((s) => s.status === 'ACTIVE').length;
  const dailyCooldownStates = validStates.filter(
    (s) => s.status === 'COOLDOWN' && s.limitType === 'DAILY' && s.cooldownUntil
  );

  let nextStatus = 'RUNNING';
  let pausedReason: string | null = null;
  let nextResumeAt: Date | null = null;

  if (remainingCount === 0) {
    if (failedCount > 0 && completedCount === 0) nextStatus = 'FAILED';
    else if (failedCount > 0) nextStatus = 'PARTIALLY_COMPLETED';
    else nextStatus = 'COMPLETED';
  } else if (activeCount === 0 && dailyCooldownStates.length === validStates.length) {
    const earliest = dailyCooldownStates
      .map((s) => new Date(s.cooldownUntil!).getTime())
      .reduce((a, b) => Math.min(a, b), Infinity);
    nextStatus = 'PAUSED';
    nextResumeAt = new Date(earliest);
    pausedReason = `All ${validStates.length} valid VirusTotal key(s) hit daily quota (HTTP 429). Auto-resumes at ${nextResumeAt.toISOString()}.`;
  } else if (activeCount === 0 && validStates.length > 0) {
    const earliest = validStates
      .map((s) => (s.cooldownUntil ? new Date(s.cooldownUntil).getTime() : Date.now() + minSpacingMs))
      .reduce((a, b) => Math.min(a, b), Infinity);
    nextResumeAt = new Date(earliest);
    nextStatus = 'RUNNING';
  }

  let completionEmailSentAt = job.completionEmailSentAt;
  if (
    (nextStatus === 'COMPLETED' || nextStatus === 'PARTIALLY_COMPLETED') &&
    job.requesterEmail &&
    !job.completionEmailSentAt
  ) {
    try {
      const catBreakdown = await prisma.vtIocRecord.groupBy({
        by: ['iocCategory', 'verdict'],
        where: { jobItems: { some: { jobId } } },
        _count: { _all: true },
      });
      const catTotals = new Map<string, { total: number; malicious: number; suspicious: number }>();
      for (const row of catBreakdown) {
        const label = row.iocCategory || 'Uncategorized';
        if (!catTotals.has(label)) catTotals.set(label, { total: 0, malicious: 0, suspicious: 0 });
        const e = catTotals.get(label)!;
        e.total += row._count._all;
        if (row.verdict === 'MALICIOUS') e.malicious += row._count._all;
        else if (row.verdict === 'SUSPICIOUS') e.suspicious += row._count._all;
      }
      const catHtml = Array.from(catTotals.entries())
        .map(
          ([cat, v]) =>
            `<li><strong>${cat}:</strong> ${v.total} total (${v.malicious} malicious, ${v.suspicious} suspicious)</li>`
        )
        .join('');

      const appUrl = process.env.NEXT_PUBLIC_APP_URL || 'https://threatledger.vercel.app';
      await sendEmail({
        to: job.requesterEmail,
        templateType: 'VT_SCAN_COMPLETED',
        subject: `[ThreatLedger] VirusTotal IOC Scan ${nextStatus === 'COMPLETED' ? 'Completed' : 'Partially Completed'} (${completedCount}/${job.totalItems})`,
        html: `<div style="font-family:sans-serif;background:#0a101f;color:#e2e8f0;padding:24px;border-radius:12px;">
          <h2 style="color:#10b981;margin-top:0;">VirusTotal IOC Scan Finished</h2>
          <p>Hi ${job.requesterName || 'Analyst'},</p>
          <p>Your VirusTotal IOC scan job has finished with status <strong>${nextStatus}</strong> across <strong>${summary?.batches.length || 1}</strong> batch(es).</p>
          <ul>
            <li><strong>Total IOCs:</strong> ${job.totalItems}</li>
            <li><strong>Completed:</strong> ${completedCount}</li>
            <li><strong>Failed:</strong> ${failedCount}</li>
          </ul>
          ${catHtml ? `<h3 style="color:#10b981;font-size:14px;">Breakdown by IOC Category</h3><ul>${catHtml}</ul>` : ''}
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
      completedBatches: summary?.completedBatches ?? 0,
      currentBatch: summary?.currentBatch ?? 1,
      activeKeyCount: activeCount,
      keyStateJson: JSON.stringify(keyStates),
      lastBatchSummary: JSON.stringify(summary?.batches || []),
      pausedReason,
      nextResumeAt,
      completionEmailSentAt,
    },
  });

  return {
    job: updatedJob,
    results: updatedIocs,
    batches: summary?.batches || [],
    keyStates,
  };
}

/**
 * Continuously processes waves for a scan job inside a single server invocation
 * so jobs keep making progress even when the analyst closes the browser.
 * Exits cleanly when terminal, paused on daily quota, or maxTotalMs is reached.
 */
export async function processJobLoop(
  jobId: string,
  options?: { maxTotalMs?: number }
) {
  const maxTotalMs = options?.maxTotalMs ?? 240_000;
  const startedAt = Date.now();
  let lastOutcome = await processJobWave(jobId);

  while (Date.now() - startedAt < maxTotalMs - 15_000) {
    const job = lastOutcome.job;
    if (!job || TERMINAL_JOB_STATUSES.has(job.status) || job.status === 'PAUSED') {
      break;
    }

    // Wait until the earliest per-minute key cooldown expires (capped to remaining budget)
    const remainingBudgetMs = maxTotalMs - 10_000 - (Date.now() - startedAt);
    if (remainingBudgetMs <= 1000) break;

    let waitMs = 2000;
    if (job.nextResumeAt) {
      const diff = new Date(job.nextResumeAt).getTime() - Date.now();
      if (diff > remainingBudgetMs) break; // Leave for next relay/cron wave
      if (diff > 0) waitMs = Math.max(1500, diff + 500);
    }

    await new Promise((resolve) => setTimeout(resolve, waitMs));
    lastOutcome = await processJobWave(jobId);
  }

  return lastOutcome;
}
