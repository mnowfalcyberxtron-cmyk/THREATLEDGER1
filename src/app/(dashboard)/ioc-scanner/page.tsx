'use client';

import React, { Suspense, useCallback, useEffect, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import {
  ShieldCheck,
  Upload,
  ScanSearch,
  Settings as SettingsIcon,
  X,
  RotateCcw,
  Download,
  RefreshCw,
  AlertTriangle,
  Info,
  CheckCircle2,
  ExternalLink,
  Play,
  Square,
  Search,
  ChevronLeft,
  ChevronRight,
  Layers,
  KeyRound,
} from 'lucide-react';

interface VtIocRow {
  id: string;
  iocType: string;
  iocCategory?: string | null;
  normalizedValue: string;
  originalValue: string;
  sourceName: string;
  verdict: string;
  maliciousCount: number;
  suspiciousCount: number;
  vtReportUrl?: string | null;
  scannedAt?: string | null;
}

interface CategorySummary {
  category: string;
  total: number;
  malicious: number;
  suspicious: number;
  harmless: number;
  undetected: number;
  pending: number;
  error: number;
}

interface BatchSummary {
  batchNumber: number;
  total: number;
  completed: number;
  failed: number;
  queued: number;
  status: string;
}

interface KeyLaneState {
  laneId: string;
  status: 'ACTIVE' | 'COOLDOWN' | 'INVALID';
  cooldownUntil: string | null;
  lastHttpStatus: number | null;
  requestsDone: number;
  rateLimitHits: number;
  limitType: 'DAILY' | 'MINUTE' | null;
}

interface VtScanJob {
  id: string;
  status: string;
  totalItems: number;
  completedItems: number;
  failedItems: number;
  batchSize?: number;
  totalBatches?: number;
  completedBatches?: number;
  currentBatch?: number;
  activeKeyCount?: number;
  pausedReason?: string | null;
  nextResumeAt?: string | null;
}

interface VtSettings {
  urlLookupEnabled: boolean;
  cacheTtlHours: number;
  requestsPerMinutePerKey: number;
  keyStatus: {
    primaryConfigured: boolean;
    fallbackConfigured: boolean;
    totalKeysConfigured?: number;
    laneIds?: string[];
  };
}

const TERMINAL_STATUSES = new Set(['COMPLETED', 'PARTIALLY_COMPLETED', 'FAILED', 'CANCELLED']);
const PAGE_SIZE = 200;

async function safeParseResponse(res: Response): Promise<{ ok: boolean; data: any; errorText?: string }> {
  const text = await res.text();
  if (!text) {
    return {
      ok: res.ok,
      data: {},
      errorText: res.ok ? undefined : `Server returned empty response (HTTP ${res.status}).`,
    };
  }
  try {
    const json = JSON.parse(text);
    return {
      ok: res.ok,
      data: json,
      errorText: res.ok ? undefined : json?.error || `Request failed (HTTP ${res.status}).`,
    };
  } catch {
    const snippet = text.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 180);
    return {
      ok: false,
      data: {},
      errorText: `Server returned a non-JSON response (HTTP ${res.status}): ${snippet || 'Please retry or upload a smaller batch.'}`,
    };
  }
}

function formatCountdown(targetIso: string | null | undefined, nowMs: number): string | null {
  if (!targetIso) return null;
  const diff = new Date(targetIso).getTime() - nowMs;
  if (diff <= 0) return 'ready';
  const totalSec = Math.ceil(diff / 1000);
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  if (h > 0) return `${h}h ${m}m ${s}s`;
  if (m > 0) return `${m}m ${s}s`;
  return `${s}s`;
}

function IocScannerInner() {
  const searchParams = useSearchParams();
  const initialCat = searchParams.get('category') || 'all';

  const [activeTab, setActiveTab] = useState<'UPLOAD' | 'SCAN' | 'SETTINGS'>(
    initialCat !== 'all' ? 'SCAN' : 'UPLOAD'
  );
  const [userRole, setUserRole] = useState<string>('ANALYST');

  // Upload state
  const [file, setFile] = useState<File | null>(null);
  const [pastedText, setPastedText] = useState('');
  const [uploadCategory, setUploadCategory] = useState('');
  const [extracting, setExtracting] = useState(false);

  // Scan / table state
  const [iocs, setIocs] = useState<VtIocRow[]>([]);
  const [totalCount, setTotalCount] = useState(0);
  const [totalAll, setTotalAll] = useState(0);
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [typeCounts, setTypeCounts] = useState<Record<string, number>>({});
  const [categorySummary, setCategorySummary] = useState<CategorySummary[]>([]);

  const [excludedIds, setExcludedIds] = useState<Set<string>>(new Set());
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [typeFilter, setTypeFilter] = useState<string>('all');
  const [iocCategoryFilter, setIocCategoryFilter] = useState<string>(initialCat);
  const [verdictFilter, setVerdictFilter] = useState<string>('ALL');
  const [searchQuery, setSearchQuery] = useState<string>('');

  // Job state
  const [job, setJob] = useState<VtScanJob | null>(null);
  const [batches, setBatches] = useState<BatchSummary[]>([]);
  const [selectedBatch, setSelectedBatch] = useState<number | null>(null);
  const [keyStates, setKeyStates] = useState<KeyLaneState[]>([]);
  const [scanning, setScanning] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  // Settings state
  const [settings, setSettings] = useState<VtSettings | null>(null);
  const [savingSettings, setSavingSettings] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const isAdmin = userRole === 'ADMIN' || userRole === 'SUPER_ADMIN';

  const loadIocs = useCallback(
    async (opts?: {
      nextPage?: number;
      nextType?: string;
      nextCat?: string;
      nextVerdict?: string;
      nextSearch?: string;
    }) => {
      const p = opts?.nextPage ?? page;
      const t = opts?.nextType ?? typeFilter;
      const c = opts?.nextCat ?? iocCategoryFilter;
      const v = opts?.nextVerdict ?? verdictFilter;
      const s = opts?.nextSearch ?? searchQuery;

      const qs = new URLSearchParams({
        page: String(p),
        limit: String(PAGE_SIZE),
      });
      if (t && t !== 'all') qs.set('iocType', t);
      if (c && c !== 'all') qs.set('iocCategory', c);
      if (v && v !== 'ALL') qs.set('verdict', v);
      if (s.trim()) qs.set('search', s.trim());

      try {
        const res = await fetch(`/api/vt/extract?${qs.toString()}`);
        const parsed = await safeParseResponse(res);
        if (!parsed.ok) return;
        const data = parsed.data;
        setIocs(data.iocs || []);
        setTotalCount(data.totalCount || 0);
        setTotalAll(data.totalAll || 0);
        setTotalPages(data.totalPages || 1);
        setTypeCounts(data.typeCounts || {});
        setCategorySummary(data.categorySummary || []);
      } catch {
        // Ignore transient errors
      }
    },
    [page, typeFilter, iocCategoryFilter, verdictFilter, searchQuery]
  );

  useEffect(() => {
    (async () => {
      try {
        const [meRes, settingsRes, jobRes] = await Promise.all([
          fetch('/api/auth/me'),
          fetch('/api/vt/settings'),
          fetch('/api/vt/scan'),
        ]);
        const [meParsed, settingsParsed, jobParsed] = await Promise.all([
          safeParseResponse(meRes),
          safeParseResponse(settingsRes),
          safeParseResponse(jobRes),
        ]);
        if (meParsed.ok) setUserRole(meParsed.data?.user?.role || 'ANALYST');
        if (settingsParsed.ok) setSettings(settingsParsed.data);
        if (jobParsed.ok && jobParsed.data?.job) {
          setJob(jobParsed.data.job);
          setBatches(jobParsed.data.batches || []);
          setKeyStates(jobParsed.data.keyStates || []);
        }
      } catch {
        // Ignore initial load errors
      }
      await loadIocs({ nextPage: 1 });
    })();
  }, []);

  // Re-fetch when filters or page change
  useEffect(() => {
    loadIocs();
  }, [page, typeFilter, iocCategoryFilter, verdictFilter]);

  // Countdown tick while waiting for cooldown
  useEffect(() => {
    if (!job || (!job.nextResumeAt && job.status !== 'PAUSED')) return;
    const id = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(id);
  }, [job?.id, job?.status, job?.nextResumeAt]);

  // Poll durable scan job while RUNNING / QUEUED / PAUSED-with-elapsed-cooldown
  useEffect(() => {
    if (!job || TERMINAL_STATUSES.has(job.status)) return;

    let delayMs = 2500;
    if (job.nextResumeAt) {
      const wait = new Date(job.nextResumeAt).getTime() - Date.now();
      if (job.status === 'PAUSED') {
        // Wait until cooldown expires (cap single timer at 60s so clock stays synced)
        if (wait > 60_000) return;
        delayMs = Math.max(2000, wait + 1000);
      } else if (wait > 0) {
        delayMs = Math.min(20_000, Math.max(2500, wait + 500));
      }
    }

    const timer = setTimeout(async () => {
      try {
        const res = await fetch(`/api/vt/scan?jobId=${encodeURIComponent(job.id)}`);
        const parsed = await safeParseResponse(res);
        if (!parsed.ok) return;
        const data = parsed.data;
        if (data.job) setJob(data.job);
        if (Array.isArray(data.batches)) setBatches(data.batches);
        if (Array.isArray(data.keyStates)) setKeyStates(data.keyStates);
        if (Array.isArray(data.results) && data.results.length > 0) {
          const updatedMap = new Map<string, VtIocRow>(
            data.results.map((r: VtIocRow) => [r.id, r])
          );
          setIocs((prev) => prev.map((r) => updatedMap.get(r.id) || r));
          // Refresh category summary counts on completion or periodically
          if (data.job && TERMINAL_STATUSES.has(data.job.status)) {
            await loadIocs();
          }
        }
      } catch {
        // Ignore transient poll errors
      }
    }, delayMs);
    return () => clearTimeout(timer);
  }, [job, loadIocs]);

  async function handleExtract(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    if (!file && !pastedText.trim()) {
      setError('Upload a supported file or paste report text first.');
      return;
    }
    setExtracting(true);
    try {
      let res: Response;
      if (file) {
        const fd = new FormData();
        fd.append('file', file);
        if (pastedText.trim()) fd.append('text', pastedText);
        if (uploadCategory.trim()) fd.append('iocCategory', uploadCategory.trim());
        res = await fetch('/api/vt/extract', { method: 'POST', body: fd });
      } else {
        res = await fetch('/api/vt/extract', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            text: pastedText,
            sourceName: 'pasted-text',
            iocCategory: uploadCategory.trim() || undefined,
          }),
        });
      }
      const parsed = await safeParseResponse(res);
      if (!parsed.ok) {
        throw new Error(parsed.errorText || 'Extraction failed');
      }
      const data = parsed.data;
      setFile(null);
      setPastedText('');
      setUploadCategory('');
      setPage(1);
      const cats = Array.isArray(data.categories) && data.categories.length > 0
        ? ` · Categories: ${data.categories.join(', ')}`
        : '';
      setNotice(
        `Extracted ${data.extractedCount} distinct IOC(s) (${data.insertedCount ?? data.extractedCount} new)${cats}.`
      );
      setActiveTab('SCAN');
      await loadIocs({ nextPage: 1 });
    } catch (err: any) {
      setError(err.message || 'Failed to extract IOCs');
    } finally {
      setExtracting(false);
    }
  }

  function handleExcludeRow(id: string) {
    setExcludedIds((prev) => new Set(prev).add(id));
    setSelectedIds((prev) => {
      const next = new Set(prev);
      next.delete(id);
      return next;
    });
  }

  function handleRestoreAllExcluded() {
    setExcludedIds(new Set());
  }

  async function handleClearAll(categoryToClear?: string) {
    setError(null);
    setNotice(null);
    try {
      const qs = categoryToClear
        ? `?category=${encodeURIComponent(categoryToClear)}`
        : '?all=true';
      const res = await fetch(`/api/vt/extract${qs}`, { method: 'DELETE' });
      const parsed = await safeParseResponse(res);
      if (!parsed.ok) throw new Error(parsed.errorText || 'Failed to clear IOCs');
      setExcludedIds(new Set());
      setSelectedIds(new Set());
      if (!categoryToClear) {
        setJob(null);
        setBatches([]);
        setIocCategoryFilter('all');
      }
      setPage(1);
      setNotice(
        categoryToClear
          ? `Cleared ${parsed.data.deletedCount ?? 0} IOC(s) in category "${categoryToClear}".`
          : `Cleared all ${parsed.data.deletedCount ?? 0} IOC(s) from the scanner.`
      );
      await loadIocs({ nextPage: 1, nextCat: categoryToClear ? 'all' : 'all' });
    } catch (err: any) {
      setError(err.message || 'Failed to clear IOCs');
    }
  }

  function toggleSelect(id: string) {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  const visibleIocs = iocs.filter((r) => !excludedIds.has(r.id));
  const scanTargetCount = Math.max(0, totalCount - excludedIds.size);

  async function handleProceedScan() {
    if (scanTargetCount === 0) {
      setError('No IOCs remaining to scan.');
      return;
    }
    setScanning(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch('/api/vt/scan', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          scanAll: true,
          iocType: typeFilter,
          iocCategory: iocCategoryFilter,
          excludedIds: Array.from(excludedIds),
        }),
      });
      const parsed = await safeParseResponse(res);
      if (!parsed.ok) throw new Error(parsed.errorText || 'VirusTotal scan failed');
      const data = parsed.data;
      if (data.job) setJob(data.job);
      if (Array.isArray(data.batches)) setBatches(data.batches);
      if (Array.isArray(data.keyStates)) setKeyStates(data.keyStates);
      await loadIocs();
      setNotice(
        `Started batched scan job for ${data.job?.totalItems ?? scanTargetCount} IOC(s) across ${data.job?.totalBatches ?? 1} batch(es).`
      );
    } catch (err: any) {
      setError(err.message || 'Scan failed');
    } finally {
      setScanning(false);
    }
  }

  async function handleJobAction(action: 'RESUME' | 'CANCEL') {
    if (!job) return;
    try {
      const res = await fetch('/api/vt/scan', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jobId: job.id, action }),
      });
      const parsed = await safeParseResponse(res);
      if (parsed.ok && parsed.data?.job) setJob(parsed.data.job);
      else if (!parsed.ok) setError(parsed.errorText || 'Failed to update job');
    } catch (err: any) {
      setError(err.message || 'Failed to update job');
    }
  }

  async function handleExport(
    format: 'csv' | 'xlsx' | 'zip',
    scope: 'all' | 'selected' | 'batch',
    batchNumberOverride?: number
  ) {
    setExporting(true);
    setError(null);
    try {
      const res = await fetch('/api/vt/export', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          format,
          scope,
          iocType: typeFilter,
          iocCategory: iocCategoryFilter,
          verdict: verdictFilter !== 'ALL' ? verdictFilter : undefined,
          iocIds: scope === 'selected' ? Array.from(selectedIds) : undefined,
          jobId: scope === 'batch' ? job?.id : undefined,
          batchNumber: scope === 'batch' ? batchNumberOverride : undefined,
        }),
      });
      if (!res.ok) {
        const parsed = await safeParseResponse(res);
        throw new Error(parsed.errorText || 'Export failed');
      }
      const cd = res.headers.get('content-disposition') || '';
      const fnMatch = cd.match(/filename="([^"]+)"/i);
      const fallbackName =
        scope === 'batch' && batchNumberOverride
          ? `threatledger-vt-iocs-batch-${batchNumberOverride}.${format}`
          : `threatledger-vt-iocs-${scope}.${format}`;
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = fnMatch?.[1] || fallbackName;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err: any) {
      setError(err.message || 'Export failed');
    } finally {
      setExporting(false);
    }
  }

  async function handleSaveSettings(e: React.FormEvent) {
    e.preventDefault();
    if (!settings || !isAdmin) return;
    setSavingSettings(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch('/api/vt/settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          urlLookupEnabled: settings.urlLookupEnabled,
          cacheTtlHours: settings.cacheTtlHours,
          requestsPerMinutePerKey: settings.requestsPerMinutePerKey,
        }),
      });
      const parsed = await safeParseResponse(res);
      if (!parsed.ok) throw new Error(parsed.errorText || 'Failed to save settings');
      setSettings(parsed.data);
      setNotice('VirusTotal scanner settings saved.');
    } catch (err: any) {
      setError(err.message || 'Failed to save settings');
    } finally {
      setSavingSettings(false);
    }
  }

  const activeKeyCount = keyStates.filter((k) => k.status === 'ACTIVE').length;
  const cooldownKeyCount = keyStates.filter((k) => k.status === 'COOLDOWN').length;
  const invalidKeyCount = keyStates.filter((k) => k.status === 'INVALID').length;
  const countdown = formatCountdown(job?.nextResumeAt, nowMs);

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-slate-800">
        <div>
          <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-emerald-400 mb-1">
            <ShieldCheck className="w-4 h-4" />
            VirusTotal IOC Enrichment
          </div>
          <h1 className="text-2xl font-extrabold text-white tracking-tight">IOC Scanner</h1>
          <p className="text-xs text-slate-400 mt-0.5">
            Bulk-extract IOCs with Excel categories, scan in parallel key-lane batches with auto-cooldown, and export verdicts.
          </p>
        </div>

        <div className="flex items-center gap-1.5 bg-[#0a101f] p-1 rounded-xl border border-slate-800 self-start">
          <button
            type="button"
            onClick={() => setActiveTab('UPLOAD')}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
              activeTab === 'UPLOAD'
                ? 'bg-emerald-500 text-slate-950'
                : 'text-slate-300 hover:bg-slate-800'
            }`}
          >
            <Upload className="w-3.5 h-3.5" />
            Upload
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('SCAN')}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
              activeTab === 'SCAN'
                ? 'bg-emerald-500 text-slate-950'
                : 'text-slate-300 hover:bg-slate-800'
            }`}
          >
            <ScanSearch className="w-3.5 h-3.5" />
            Scan ({totalAll})
          </button>
          {isAdmin && (
            <button
              type="button"
              onClick={() => setActiveTab('SETTINGS')}
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                activeTab === 'SETTINGS'
                  ? 'bg-emerald-500 text-slate-950'
                  : 'text-slate-300 hover:bg-slate-800'
              }`}
            >
              <SettingsIcon className="w-3.5 h-3.5" />
              Settings
            </button>
          )}
        </div>
      </div>

      {error && (
        <div className="p-3 rounded-lg bg-rose-950/50 border border-rose-500/40 text-xs text-rose-200 flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {notice && (
        <div className="p-3 rounded-lg bg-emerald-950/40 border border-emerald-500/30 text-xs text-emerald-200 flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
          <span>{notice}</span>
        </div>
      )}

      {/* UPLOAD VIEW */}
      {activeTab === 'UPLOAD' && (
        <form
          onSubmit={handleExtract}
          className="p-6 rounded-xl bg-[#0a101f] border border-slate-800 space-y-5 max-w-3xl"
        >
          <div className="p-3 rounded-lg bg-slate-900/70 border border-slate-800 text-xs text-slate-300 flex items-start gap-2.5">
            <Info className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
            <span>
              Original files are parsed in memory and discarded immediately. Excel/CSV columns named{' '}
              <code className="text-emerald-300">ioc</code>,{' '}
              <code className="text-emerald-300">IOC Type</code>, and{' '}
              <code className="text-emerald-300">ioc category</code> (e.g., <strong>Artex</strong>) are preserved automatically. MITRE ATT&amp;CK TTP IDs (e.g.,{' '}
              <code className="text-emerald-300">T1059.001</code>) are excluded.
            </span>
          </div>

          <div className="space-y-2">
            <label className="block text-xs font-semibold text-slate-300">
              Upload Report / Indicator File (XLSX, CSV, PDF, DOCX, PPTX, RTF, MBOX, ZIP, TAR/GZ/TGZ, TXT, LOG, MD, JSON, YAML, XML, HTML, EML)
            </label>
            <input
              type="file"
              accept=".pdf,.docx,.pptx,.rtf,.mbox,.zip,.tar,.gz,.tgz,.txt,.log,.md,.csv,.tsv,.json,.jsonl,.yaml,.yml,.xml,.html,.eml,.xlsx,.xlsm,.xls"
              onChange={(e) => setFile(e.target.files?.[0] || null)}
              className="block w-full text-xs text-slate-300 file:mr-4 file:py-2 file:px-4 file:rounded-lg file:border-0 file:text-xs file:font-semibold file:bg-slate-800 file:text-emerald-400 hover:file:bg-slate-700"
            />
          </div>

          <div className="space-y-2">
            <label className="block text-xs font-semibold text-slate-300">
              Default IOC Category (optional — used for pasted IOCs or files without an{' '}
              <code className="text-emerald-300">ioc category</code> column)
            </label>
            <input
              type="text"
              value={uploadCategory}
              onChange={(e) => setUploadCategory(e.target.value)}
              placeholder="e.g. Artex"
              className="w-full max-w-sm rounded-lg bg-slate-950 border border-slate-800 px-3 py-2 text-xs text-slate-200 placeholder-slate-500 focus:outline-none focus:border-emerald-500/50"
            />
          </div>

          <div className="space-y-2">
            <label className="block text-xs font-semibold text-slate-300">
              Or Paste Report Text / IOCs
            </label>
            <textarea
              rows={7}
              value={pastedText}
              onChange={(e) => setPastedText(e.target.value)}
              placeholder="Paste threat report text, defanged URLs (hxxps://...), IPv4/IPv6, domains, or hashes..."
              className="w-full rounded-lg bg-slate-950 border border-slate-800 p-3 text-xs text-slate-200 placeholder-slate-500 focus:outline-none focus:border-emerald-500/50"
            />
          </div>

          <button
            type="submit"
            disabled={extracting}
            className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 disabled:opacity-60 text-slate-950 font-bold text-xs cursor-pointer"
          >
            {extracting ? (
              <>
                <RefreshCw className="w-4 h-4 animate-spin" />
                Bulk Extracting IOCs...
              </>
            ) : (
              <>
                <Upload className="w-4 h-4" />
                Extract IOCs &amp; Review
              </>
            )}
          </button>
        </form>
      )}

      {/* SCAN VIEW */}
      {activeTab === 'SCAN' && (
        <div className="space-y-4">
          <div className="p-3 rounded-lg bg-amber-950/30 border border-amber-500/30 text-xs text-amber-200 flex items-start gap-2.5">
            <Info className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
            <span>
              Submitting a URL sends that URL to VirusTotal for lookup. Click <strong>X</strong> on any row to exclude it from this scan (stored records remain preserved). Large lists (10k+) run batch-by-batch across all valid API keys and pause automatically on quota cooldown.
            </span>
          </div>

          {/* IOC Category Summary Cards */}
          {categorySummary.length > 0 && (
            <div className="p-4 rounded-xl bg-[#0a101f] border border-slate-800 space-y-3">
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="font-semibold text-white flex items-center gap-1.5">
                  <Layers className="w-4 h-4 text-emerald-400" />
                  IOC Categories ({categorySummary.length})
                </span>
                {iocCategoryFilter !== 'all' && (
                  <button
                    type="button"
                    onClick={() => {
                      setIocCategoryFilter('all');
                      setPage(1);
                    }}
                    className="text-emerald-400 hover:text-emerald-300 font-semibold cursor-pointer"
                  >
                    Show All Categories
                  </button>
                )}
              </div>
              <div className="flex flex-wrap gap-2">
                {categorySummary.map((cs) => {
                  const key = cs.category === 'Uncategorized' ? '__uncategorized__' : cs.category;
                  const active = iocCategoryFilter === key;
                  return (
                    <button
                      key={cs.category}
                      type="button"
                      onClick={() => {
                        setIocCategoryFilter(active ? 'all' : key);
                        setPage(1);
                      }}
                      className={`px-3 py-2 rounded-lg border text-left text-[11px] transition-colors cursor-pointer ${
                        active
                          ? 'bg-emerald-500/20 border-emerald-500/50 text-white'
                          : 'bg-slate-950/70 border-slate-800 text-slate-300 hover:border-slate-600'
                      }`}
                    >
                      <div className="font-bold flex items-center gap-2">
                        <span>{cs.category}</span>
                        <span className="font-mono text-emerald-300">{cs.total}</span>
                      </div>
                      <div className="flex items-center gap-2 text-[10px] mt-0.5 text-slate-400">
                        <span className="text-rose-400">{cs.malicious} mal</span>
                        <span className="text-amber-400">{cs.suspicious} susp</span>
                        <span>{cs.pending} pend</span>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* Batch-Wise Job Progress & Key Lane Status */}
          {job && (
            <div className="p-4 rounded-xl bg-[#0a101f] border border-slate-800 space-y-3 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-semibold text-white">Scan Job:</span>
                  <span className="px-2 py-0.5 rounded bg-slate-800 text-emerald-300 font-mono text-[11px]">
                    {job.status}
                  </span>
                  <span className="text-slate-300">
                    {job.completedItems}/{job.totalItems} done
                    {job.failedItems > 0 ? ` · ${job.failedItems} failed` : ''}
                  </span>
                  <span className="text-slate-400">
                    · Batch {job.currentBatch || 1}/{job.totalBatches || batches.length || 1} ({job.completedBatches || 0} finished)
                  </span>
                  {countdown && !TERMINAL_STATUSES.has(job.status) && (
                    <span className="px-2 py-0.5 rounded bg-amber-950/60 border border-amber-500/30 text-amber-300 font-mono text-[10px]">
                      Next wave: {countdown}
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-2">
                  {job.status === 'PAUSED' && (
                    <button
                      type="button"
                      onClick={() => handleJobAction('RESUME')}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-semibold cursor-pointer"
                    >
                      <Play className="w-3 h-3" />
                      Resume Now
                    </button>
                  )}
                  {!TERMINAL_STATUSES.has(job.status) && (
                    <button
                      type="button"
                      onClick={() => handleJobAction('CANCEL')}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-rose-700 hover:bg-rose-600 text-white text-[11px] font-semibold cursor-pointer"
                    >
                      <Square className="w-3 h-3" />
                      Cancel
                    </button>
                  )}
                </div>
              </div>

              {job.pausedReason && (
                <div className="text-amber-300 text-[11px]">{job.pausedReason}</div>
              )}

              {/* API Key Lanes Status (no secret values) */}
              {keyStates.length > 0 && (
                <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-400 pt-1 border-t border-slate-800/80">
                  <span className="inline-flex items-center gap-1 text-slate-300 font-semibold">
                    <KeyRound className="w-3.5 h-3.5 text-emerald-400" />
                    Key Lanes ({keyStates.length}):
                  </span>
                  <span className="text-emerald-400">{activeKeyCount} active</span>
                  <span className="text-amber-400">{cooldownKeyCount} cooldown</span>
                  {invalidKeyCount > 0 && (
                    <span className="text-rose-400">{invalidKeyCount} invalid (401/403)</span>
                  )}
                  {!TERMINAL_STATUSES.has(job.status) && job.status !== 'PAUSED' && (
                    <span className="ml-auto px-2 py-0.5 rounded bg-emerald-950/50 border border-emerald-500/30 text-emerald-300 text-[10px]">
                      Background runner active (safe to close browser)
                    </span>
                  )}
                </div>
              )}

              {/* Batch-Wise Result Pills (clickable to download that batch alone) */}
              {batches.length > 0 && (
                <div className="space-y-2 pt-2 border-t border-slate-800/80">
                  <div className="flex flex-wrap items-center gap-1.5">
                    {batches.slice(0, 30).map((b) => {
                      const isSelected = selectedBatch === b.batchNumber;
                      return (
                        <button
                          key={b.batchNumber}
                          type="button"
                          onClick={() =>
                            setSelectedBatch(isSelected ? null : b.batchNumber)
                          }
                          title={`Click to download Batch ${b.batchNumber}`}
                          className={`px-2 py-1 rounded text-[10px] font-mono border cursor-pointer transition-colors ${
                            isSelected
                              ? 'ring-1 ring-emerald-400 bg-emerald-500/20 border-emerald-400 text-white'
                              : b.status === 'COMPLETED'
                              ? 'bg-emerald-950/50 border-emerald-500/40 text-emerald-300 hover:border-emerald-300'
                              : b.status === 'RUNNING'
                              ? 'bg-sky-950/50 border-sky-500/40 text-sky-300 hover:border-sky-300'
                              : b.status === 'PARTIALLY_COMPLETED' || b.status === 'FAILED'
                              ? 'bg-rose-950/50 border-rose-500/40 text-rose-300 hover:border-rose-300'
                              : 'bg-slate-900 border-slate-800 text-slate-400 hover:border-slate-600'
                          }`}
                        >
                          B{b.batchNumber}: {b.completed}/{b.total}
                        </button>
                      );
                    })}
                    {batches.length > 30 && (
                      <span className="px-2 py-1 text-[10px] text-slate-500">
                        +{batches.length - 30} more batches
                      </span>
                    )}
                  </div>

                  {/* Per-batch download controls */}
                  <div className="flex flex-wrap items-center gap-2 text-[11px]">
                    <span className="text-slate-400 font-semibold">Download Batch:</span>
                    <select
                      value={selectedBatch ?? batches[0]?.batchNumber ?? 1}
                      onChange={(e) => setSelectedBatch(Number(e.target.value))}
                      className="rounded bg-slate-950 border border-slate-700 px-2 py-1 text-[11px] text-slate-200"
                    >
                      {batches.map((b) => (
                        <option key={b.batchNumber} value={b.batchNumber}>
                          Batch {b.batchNumber} ({b.completed}/{b.total} · {b.status})
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      disabled={exporting}
                      onClick={() =>
                        handleExport('csv', 'batch', selectedBatch ?? batches[0]?.batchNumber ?? 1)
                      }
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-slate-800 hover:bg-slate-700 disabled:opacity-50 text-emerald-300 font-semibold border border-slate-700 cursor-pointer"
                    >
                      <Download className="w-3 h-3" />
                      Batch {selectedBatch ?? batches[0]?.batchNumber ?? 1}
                      {verdictFilter !== 'ALL' ? ` ${verdictFilter}` : ''} CSV
                    </button>
                    <button
                      type="button"
                      disabled={exporting}
                      onClick={() =>
                        handleExport('xlsx', 'batch', selectedBatch ?? batches[0]?.batchNumber ?? 1)
                      }
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-slate-800 hover:bg-slate-700 disabled:opacity-50 text-emerald-300 font-semibold border border-slate-700 cursor-pointer"
                    >
                      <Download className="w-3 h-3" />
                      Batch {selectedBatch ?? batches[0]?.batchNumber ?? 1}
                      {verdictFilter !== 'ALL' ? ` ${verdictFilter}` : ''} XLSX
                    </button>
                    <button
                      type="button"
                      disabled={exporting}
                      onClick={() =>
                        handleExport('zip', 'batch', selectedBatch ?? batches[0]?.batchNumber ?? 1)
                      }
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-slate-800 hover:bg-slate-700 disabled:opacity-50 text-slate-200 font-semibold border border-slate-700 cursor-pointer"
                    >
                      <Download className="w-3 h-3" />
                      Batch {selectedBatch ?? batches[0]?.batchNumber ?? 1}
                      {verdictFilter !== 'ALL' ? ` ${verdictFilter}` : ''} ZIP
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

          {excludedIds.size > 0 && (
            <div className="p-2.5 rounded-lg bg-slate-900/80 border border-slate-800 flex items-center justify-between text-xs text-slate-300">
              <span>{excludedIds.size} IOC(s) excluded from this scan submission.</span>
              <button
                type="button"
                onClick={handleRestoreAllExcluded}
                className="inline-flex items-center gap-1 text-emerald-400 hover:text-emerald-300 font-semibold cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                Restore All
              </button>
            </div>
          )}

          {/* Filters & Search */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-1.5">
              {['all', 'ipv4', 'ipv6', 'domain', 'url', 'md5', 'sha1', 'sha256'].map((t) => (
                <button
                  key={t}
                  type="button"
                  onClick={() => {
                    setTypeFilter(t);
                    setPage(1);
                  }}
                  className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold uppercase cursor-pointer border ${
                    typeFilter === t
                      ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40'
                      : 'bg-[#0a101f] text-slate-400 border-slate-800 hover:text-white'
                  }`}
                >
                  {t} {t !== 'all' && typeCounts[t] ? `(${typeCounts[t]})` : ''}
                </button>
              ))}
            </div>

            <div className="flex items-center gap-2">
              <select
                value={verdictFilter}
                onChange={(e) => {
                  setVerdictFilter(e.target.value);
                  setPage(1);
                }}
                className="rounded-lg bg-[#0a101f] border border-slate-800 px-2.5 py-1.5 text-xs text-slate-200"
              >
                <option value="ALL">All Verdicts</option>
                <option value="MALICIOUS">Malicious</option>
                <option value="SUSPICIOUS">Suspicious</option>
                <option value="HARMLESS">Harmless</option>
                <option value="UNDETECTED">Undetected</option>
                <option value="PENDING">Pending</option>
                <option value="ERROR">Error</option>
              </select>

              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  setPage(1);
                  loadIocs({ nextPage: 1 });
                }}
                className="flex items-center gap-1"
              >
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search IOC or category..."
                  className="rounded-lg bg-[#0a101f] border border-slate-800 px-2.5 py-1.5 text-xs text-slate-200 placeholder-slate-500 w-44"
                />
                <button
                  type="submit"
                  className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 cursor-pointer"
                  title="Search"
                >
                  <Search className="w-3.5 h-3.5" />
                </button>
              </form>
            </div>
          </div>

          {/* Action Toolbar */}
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleProceedScan}
              disabled={scanning || scanTargetCount === 0}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-emerald-500 hover:bg-emerald-400 disabled:opacity-50 text-slate-950 font-bold text-xs cursor-pointer"
            >
              {scanning ? (
                <>
                  <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                  Starting...
                </>
              ) : (
                <>
                  <ScanSearch className="w-3.5 h-3.5" />
                  Proceed to VirusTotal ({scanTargetCount})
                </>
              )}
            </button>

            <button
              type="button"
              disabled={exporting || totalCount === 0}
              onClick={() => handleExport('zip', 'all')}
              className="inline-flex items-center gap-1 px-3 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 disabled:opacity-50 text-slate-200 text-xs font-medium border border-slate-700 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              {verdictFilter !== 'ALL' ? `${verdictFilter} Categories (ZIP)` : 'All Categories (ZIP)'}
            </button>
            <button
              type="button"
              disabled={exporting || totalCount === 0}
              onClick={() => handleExport('csv', 'all')}
              className="inline-flex items-center gap-1 px-3 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 disabled:opacity-50 text-slate-200 text-xs font-medium border border-slate-700 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              {verdictFilter !== 'ALL' ? `${verdictFilter} CSV` : 'All CSV'}
            </button>
            <button
              type="button"
              disabled={exporting || totalCount === 0}
              onClick={() => handleExport('xlsx', 'all')}
              className="inline-flex items-center gap-1 px-3 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 disabled:opacity-50 text-slate-200 text-xs font-medium border border-slate-700 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              {verdictFilter !== 'ALL' ? `${verdictFilter} XLSX` : 'All XLSX'}
            </button>
            <button
              type="button"
              disabled={exporting || selectedIds.size === 0}
              onClick={() => handleExport('csv', 'selected')}
              className="inline-flex items-center gap-1 px-3 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 disabled:opacity-50 text-emerald-300 text-xs font-medium border border-slate-700 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              Selected CSV ({selectedIds.size})
            </button>
            <button
              type="button"
              disabled={exporting || selectedIds.size === 0}
              onClick={() => handleExport('xlsx', 'selected')}
              className="inline-flex items-center gap-1 px-3 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 disabled:opacity-50 text-emerald-300 text-xs font-medium border border-slate-700 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              Selected XLSX ({selectedIds.size})
            </button>
            {iocCategoryFilter !== 'all' && (
              <button
                type="button"
                disabled={scanning}
                onClick={() => handleClearAll(iocCategoryFilter)}
                className="inline-flex items-center gap-1 px-3 py-2 rounded-lg bg-rose-950/60 hover:bg-rose-900/70 disabled:opacity-50 text-rose-300 text-xs font-medium border border-rose-500/30 cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
                Clear Category
              </button>
            )}
            <button
              type="button"
              disabled={totalAll === 0 || scanning}
              onClick={() => handleClearAll()}
              className="inline-flex items-center gap-1 px-3 py-2 rounded-lg bg-rose-950/60 hover:bg-rose-900/70 disabled:opacity-50 text-rose-300 text-xs font-medium border border-rose-500/30 cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
              Clear All
            </button>
          </div>

          <div className="rounded-xl bg-[#0a101f] border border-slate-800 overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead className="bg-slate-950/80 text-slate-400 border-b border-slate-800">
                <tr>
                  <th className="px-3 py-2.5 w-8">Select</th>
                  <th className="px-3 py-2.5">Type</th>
                  <th className="px-3 py-2.5">IOC Category</th>
                  <th className="px-3 py-2.5">IOC Value</th>
                  <th className="px-3 py-2.5">Verdict</th>
                  <th className="px-3 py-2.5">Malicious</th>
                  <th className="px-3 py-2.5">Suspicious</th>
                  <th className="px-3 py-2.5">VT Report</th>
                  <th className="px-3 py-2.5 text-right">Exclude</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {visibleIocs.length === 0 ? (
                  <tr>
                    <td colSpan={9} className="px-4 py-8 text-center text-slate-500">
                      No IOCs matching the current filter. Upload a file/text or restore excluded rows.
                    </td>
                  </tr>
                ) : (
                  visibleIocs.map((row) => {
                    const notChecked = row.verdict === 'PENDING';
                    return (
                      <tr key={row.id} className="hover:bg-slate-900/50">
                        <td className="px-3 py-2">
                          <input
                            type="checkbox"
                            checked={selectedIds.has(row.id)}
                            onChange={() => toggleSelect(row.id)}
                            className="accent-emerald-500"
                          />
                        </td>
                        <td className="px-3 py-2 uppercase font-mono text-[11px] text-slate-300">
                          {row.iocType}
                        </td>
                        <td className="px-3 py-2 text-[11px] text-emerald-300 font-semibold">
                          {row.iocCategory || '—'}
                        </td>
                        <td className="px-3 py-2 font-mono text-slate-100 break-all max-w-xs">
                          {row.normalizedValue}
                        </td>
                        <td className="px-3 py-2">
                          <span
                            className={`px-2 py-0.5 rounded text-[10px] font-bold uppercase ${
                              row.verdict === 'MALICIOUS'
                                ? 'bg-rose-500/20 text-rose-300 border border-rose-500/40'
                                : row.verdict === 'SUSPICIOUS'
                                ? 'bg-amber-500/20 text-amber-300 border border-amber-500/40'
                                : row.verdict === 'HARMLESS'
                                ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'
                                : 'bg-slate-800 text-slate-300'
                            }`}
                          >
                            {row.verdict}
                          </span>
                        </td>
                        <td className="px-3 py-2 text-rose-400 font-semibold">
                          {notChecked ? '—' : row.maliciousCount}
                        </td>
                        <td className="px-3 py-2 text-amber-400">
                          {notChecked ? '—' : row.suspiciousCount}
                        </td>
                        <td className="px-3 py-2">
                          {row.vtReportUrl ? (
                            <a
                              href={row.vtReportUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="text-emerald-400 hover:text-emerald-300 inline-flex items-center"
                              title="Open VirusTotal Report"
                            >
                              <ExternalLink className="w-3.5 h-3.5" />
                            </a>
                          ) : (
                            '—'
                          )}
                        </td>
                        <td className="px-3 py-2 text-right">
                          <button
                            type="button"
                            onClick={() => handleExcludeRow(row.id)}
                            title="Exclude from this scan"
                            className="p-1 rounded hover:bg-slate-800 text-slate-400 hover:text-rose-400 cursor-pointer"
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>

          {/* Pagination */}
          {totalPages > 1 && (
            <div className="flex items-center justify-between text-xs text-slate-400">
              <span>
                Page <strong className="text-white">{page}</strong> of{' '}
                <strong className="text-white">{totalPages}</strong> ({totalCount} IOCs)
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={page <= 1}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-[#0a101f] border border-slate-800 disabled:opacity-40 hover:text-white cursor-pointer"
                >
                  <ChevronLeft className="w-3.5 h-3.5" />
                  Prev
                </button>
                <button
                  type="button"
                  disabled={page >= totalPages}
                  onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                  className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-[#0a101f] border border-slate-800 disabled:opacity-40 hover:text-white cursor-pointer"
                >
                  Next
                  <ChevronRight className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* SETTINGS VIEW (Admin / Super Admin only) */}
      {activeTab === 'SETTINGS' && isAdmin && settings && (
        <form
          onSubmit={handleSaveSettings}
          className="p-6 rounded-xl bg-[#0a101f] border border-slate-800 space-y-5 max-w-xl"
        >
          <div className="space-y-2 p-3.5 rounded-lg bg-slate-950/70 border border-slate-800 text-xs">
            <div className="font-semibold text-white">Server-Side API Key Status</div>
            <div className="flex items-center justify-between text-slate-300">
              <span>Total Distinct Keys Configured</span>
              <span className="text-emerald-400 font-bold">
                {settings.keyStatus.totalKeysConfigured ??
                  (Number(settings.keyStatus.primaryConfigured) +
                    Number(settings.keyStatus.fallbackConfigured))}
              </span>
            </div>
            <div className="flex items-center justify-between text-slate-300">
              <span>Primary Key (VT_API_KEY)</span>
              <span className={settings.keyStatus.primaryConfigured ? 'text-emerald-400' : 'text-rose-400'}>
                {settings.keyStatus.primaryConfigured ? 'Configured' : 'Not Set'}
              </span>
            </div>
            <div className="flex items-center justify-between text-slate-300">
              <span>Fallback Key (VT_API_FALLBACK_KEY)</span>
              <span className={settings.keyStatus.fallbackConfigured ? 'text-emerald-400' : 'text-slate-500'}>
                {settings.keyStatus.fallbackConfigured ? 'Configured' : 'Not Set'}
              </span>
            </div>
            <p className="text-[11px] text-slate-500 pt-1">
              API keys are managed strictly via server-side environment variables and are never exposed or editable in the UI.
            </p>
          </div>

          <label className="flex items-start gap-3 text-xs text-slate-200 cursor-pointer">
            <input
              type="checkbox"
              checked={settings.urlLookupEnabled}
              onChange={(e) =>
                setSettings({ ...settings, urlLookupEnabled: e.target.checked })
              }
              className="mt-0.5 accent-emerald-500"
            />
            <span>
              <strong className="block text-white">Enable URL Lookups</strong>
              <span className="text-slate-400">
                When enabled, submitting a URL sends that URL to VirusTotal for analysis.
              </span>
            </span>
          </label>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-semibold text-slate-300 mb-1">
                Cache TTL (Hours)
              </label>
              <input
                type="number"
                min={1}
                max={720}
                value={settings.cacheTtlHours}
                onChange={(e) =>
                  setSettings({ ...settings, cacheTtlHours: Number(e.target.value || 24) })
                }
                className="w-full rounded-lg bg-slate-950 border border-slate-800 px-3 py-2 text-xs text-white"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-300 mb-1">
                Requests / Min / Key
              </label>
              <input
                type="number"
                min={1}
                max={60}
                value={settings.requestsPerMinutePerKey}
                onChange={(e) =>
                  setSettings({
                    ...settings,
                    requestsPerMinutePerKey: Number(e.target.value || 4),
                  })
                }
                className="w-full rounded-lg bg-slate-950 border border-slate-800 px-3 py-2 text-xs text-white"
              />
            </div>
          </div>

          <button
            type="submit"
            disabled={savingSettings}
            className="px-5 py-2.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 disabled:opacity-60 text-slate-950 font-bold text-xs cursor-pointer"
          >
            {savingSettings ? 'Saving...' : 'Save Settings'}
          </button>
        </form>
      )}
    </div>
  );
}

export default function IocScannerPage() {
  return (
    <Suspense fallback={<div className="text-xs text-slate-400 p-6">Loading IOC Scanner...</div>}>
      <IocScannerInner />
    </Suspense>
  );
}
