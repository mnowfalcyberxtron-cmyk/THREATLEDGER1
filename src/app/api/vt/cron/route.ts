import { NextRequest, NextResponse } from 'next/server';
import prisma from '@/lib/prisma';
import { processJobWave } from '@/lib/vt/job-runner';

export const maxDuration = 60;

export async function GET(req: NextRequest) {
  const cronSecret = process.env.CRON_SECRET?.trim();
  if (cronSecret) {
    const authHeader = req.headers.get('authorization');
    if (authHeader !== `Bearer ${cronSecret}`) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
  }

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

  // Process a wave for active queued/running jobs so daily resets automatically resume scanning
  const activeJobs = await prisma.vtScanJob.findMany({
    where: { status: { in: ['QUEUED', 'RUNNING'] } },
    orderBy: { createdAt: 'asc' },
    take: 3,
    select: { id: true },
  });

  const processed: Array<{ jobId: string; status: string | undefined; completed: number | undefined }> = [];
  for (const job of activeJobs) {
    const outcome = await processJobWave(job.id);
    processed.push({
      jobId: job.id,
      status: outcome.job?.status,
      completed: outcome.job?.completedItems,
    });
  }

  return NextResponse.json({
    ok: true,
    resumedJobs: resumed.count,
    processed,
  });
}
