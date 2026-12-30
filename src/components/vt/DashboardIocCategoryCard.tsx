import React from 'react';
import Link from 'next/link';
import prisma from '@/lib/prisma';
import { ShieldCheck, ArrowUpRight } from 'lucide-react';

export async function DashboardIocCategoryCard() {
  const groups = await prisma.vtIocRecord
    .groupBy({
      by: ['iocCategory', 'verdict'],
      _count: { _all: true },
    })
    .catch(() => []);

  if (!groups || groups.length === 0) return null;

  const map = new Map<
    string,
    { rawKey: string; label: string; total: number; malicious: number; suspicious: number; pending: number; checked: number }
  >();

  for (const g of groups) {
    const label = g.iocCategory || 'Uncategorized';
    const rawKey = g.iocCategory || '__uncategorized__';
    if (!map.has(label)) {
      map.set(label, { rawKey, label, total: 0, malicious: 0, suspicious: 0, pending: 0, checked: 0 });
    }
    const entry = map.get(label)!;
    const count = g._count._all;
    entry.total += count;
    if (g.verdict === 'MALICIOUS') {
      entry.malicious += count;
      entry.checked += count;
    } else if (g.verdict === 'SUSPICIOUS') {
      entry.suspicious += count;
      entry.checked += count;
    } else if (g.verdict === 'PENDING') {
      entry.pending += count;
    } else {
      entry.checked += count;
    }
  }

  const summaries = Array.from(map.values()).sort((a, b) => b.total - a.total).slice(0, 8);

  return (
    <div className="p-5 rounded-xl bg-[#0a101f] border border-slate-800 space-y-4">
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <ShieldCheck className="w-4 h-4 text-emerald-400" />
          <h3 className="text-sm font-bold text-white">IOC Scanner Breakdown by Category</h3>
        </div>
        <Link
          href="/ioc-scanner"
          className="text-xs text-emerald-400 hover:text-emerald-300 font-semibold inline-flex items-center gap-1"
        >
          <span>Open IOC Scanner</span>
          <ArrowUpRight className="w-3.5 h-3.5" />
        </Link>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
        {summaries.map((item) => (
          <Link
            key={item.rawKey}
            href={`/ioc-scanner?category=${encodeURIComponent(item.rawKey)}`}
            className="p-3.5 rounded-lg bg-slate-950/70 border border-slate-800 hover:border-emerald-500/40 transition-colors space-y-1.5"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-bold text-white truncate">{item.label}</span>
              <span className="text-[11px] font-mono text-slate-400">{item.total}</span>
            </div>
            <div className="flex items-center gap-2.5 text-[11px]">
              <span className="text-rose-400 font-semibold">{item.malicious} mal</span>
              <span className="text-amber-400">{item.suspicious} susp</span>
              <span className="text-emerald-400">{item.checked} chk</span>
              {item.pending > 0 && <span className="text-slate-500">{item.pending} pend</span>}
            </div>
          </Link>
        ))}
      </div>
    </div>
  );
}
