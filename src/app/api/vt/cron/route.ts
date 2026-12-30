import { NextRequest, NextResponse } from 'next/server';
import prisma from '@/lib/prisma';
import { processJobLoop, TERMINAL_JOB_STATUSES } from '@/lib/vt/job-runner';

export const maxDuration = 300;
const MAX_RELAY_HOPS = 60;

export async function GET(req: NextRequest) {
  const cronSecret = process.env.CRON_SECRET?.trim();
  if (cronSecret) {
    const authHeader = req.headers.get('authorization');
    if (authHeader !== `Bearer ${cronSecret}`) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
  }

  const hop = Math.max(0, Number(req.headers.get('x-vt-relay-hop') || 0));
  const now = new Date();

  const resumed = await prisma.vtScanJob.updateMany({
    where: {
      status: 'PAUSED',
      OR: [{ nextResumeAt: null }, { nextResumeAt: { lte: now } }],
    },
    data: {
      status: 'QUEUED',
      pausedReason: null,
      nextResumeAt: null,
    },
  });

  const activeJobs = await prisma.vtScanJob.findMany({
    where: { status: { in: ['QUEUED', 'RUNNING'] } },
    orderBy: { createdAt: 'asc' },
    take: 2,
    select: { id: true },
  });

  const processed: Array<{
    jobId: string;
    status: string | undefined;
    completed: number | undefined;
    total: number | undefined;
  }> = [];

  let shouldRelay = false;
  for (const job of activeJobs) {
    const outcome = await processJobLoop(job.id, { maxTotalMs: 240_000 });
    const status = outcome.job?.status;
    processed.push({
      jobId: job.id,
      status,
      completed: outcome.job?.completedItems,
      total: outcome.job?.totalItems,
    });
    if (status && !TERMINAL_JOB_STATUSES.has(status) && status !== 'PAUSED') {
      shouldRelay = true;
    }
  }

  // Chain the next bounded background segment if more IOCs remain and not daily-paused
  if (shouldRelay && hop < MAX_RELAY_HOPS) {
    const baseUrl = process.env.NEXT_PUBLIC_APP_URL || req.nextUrl.origin;
    const headers: Record<string, string> = {
      'x-vt-relay-hop': String(hop + 1),
    };
    if (cronSecret) {
      headers.authorization = `Bearer ${cronSecret}`;
    }
    fetch(`${baseUrl.replace(/\/$/, '')}/api/vt/cron`, {
      method: 'GET',
      headers,
      signal: AbortSignal.timeout(5000),
    }).catch(() => {});
  }

  return NextResponse.json({
    ok: true,
    hop,
    resumedJobs: resumed.count,
    processed,
    relayedNext: shouldRelay && hop < MAX_RELAY_HOPS,
  });
}
