import { NextRequest, NextResponse } from 'next/server';
import prisma from '@/lib/prisma';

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

  return NextResponse.json({
    ok: true,
    resumedJobs: resumed.count,
  });
}
