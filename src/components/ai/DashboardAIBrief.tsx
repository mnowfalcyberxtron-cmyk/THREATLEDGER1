'use client';

import { useState } from 'react';
import Link from 'next/link';
import { Bot, Sparkles, RefreshCw, ArrowRight, ShieldAlert, AlertTriangle } from 'lucide-react';

export function DashboardAIBrief() {
  const [brief, setBrief] = useState<string | null>(null);
  const [meta, setMeta] = useState<{ model?: string; keyUsed?: string } | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleGenerateBrief() {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch('/api/ai/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mode: 'EXECUTIVE_BRIEF',
          message:
            'Generate an executive SOC briefing covering: 1) Current team workload, overdue deadlines, and timely completions; 2) Top active ransomware groups, exploited CVEs, malware/tools, and MITRE ATT&CK techniques; 3) Recent system sync/audit health and immediate action items.',
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Failed to generate executive briefing');
      }
      setBrief(data.reply);
      setMeta({ model: data.model, keyUsed: data.keyUsed });
    } catch (err: any) {
      setError(err.message || 'Unable to reach AI Copilot');
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="bg-slate-900/60 border border-slate-800 rounded-xl p-5 space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="w-9 h-9 rounded-lg bg-emerald-500/10 border border-emerald-500/30 flex items-center justify-center shrink-0">
            <Bot className="w-5 h-5 text-emerald-400" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h2 className="text-sm font-semibold text-white">ThreatLedger AI Executive SOC Brief</h2>
              <span className="text-[10px] font-bold uppercase tracking-wider px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-400 border border-emerald-500/30">
                Groq Live
              </span>
            </div>
            <p className="text-xs text-slate-400">
              Real-time synthesis of analyst deadlines, threat actors, CVEs, malware, and audit logs.
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={handleGenerateBrief}
            disabled={loading}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-60 text-white text-xs font-medium transition-colors cursor-pointer"
          >
            {loading ? (
              <>
                <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                Analyzing DB &amp; Logs...
              </>
            ) : (
              <>
                <Sparkles className="w-3.5 h-3.5" />
                {brief ? 'Refresh Brief' : 'Generate AI SOC Brief'}
              </>
            )}
          </button>

          <Link
            href="/ai-assistant"
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-medium border border-slate-700 transition-colors"
          >
            Open Copilot
            <ArrowRight className="w-3.5 h-3.5" />
          </Link>
        </div>
      </div>

      {error && (
        <div className="flex items-center gap-2 p-3 rounded-lg bg-rose-950/50 border border-rose-500/40 text-xs text-rose-200">
          <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {brief && (
        <div className="rounded-lg bg-slate-950/70 border border-slate-800/80 p-4 space-y-2">
          <div className="text-xs text-slate-200 whitespace-pre-wrap leading-relaxed font-sans">
            {brief}
          </div>
          {meta?.model && (
            <div className="pt-2 border-t border-slate-800/80 flex items-center justify-between text-[11px] text-slate-500">
              <span className="flex items-center gap-1">
                <ShieldAlert className="w-3 h-3 text-emerald-400" />
                Role-scoped live database &amp; audit log snapshot
              </span>
              <span>
                {meta.model} ({meta.keyUsed === 'FALLBACK' ? 'Fallback Key' : 'Primary Key'})
              </span>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
