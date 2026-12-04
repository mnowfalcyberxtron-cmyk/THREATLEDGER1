'use client';

import React, { useEffect, useState } from 'react';
import {
  ShieldCheck,
  Upload,
  ScanSearch,
  Settings as SettingsIcon,
  Trash2,
  Download,
  RefreshCw,
  AlertTriangle,
  Info,
  CheckCircle2,
} from 'lucide-react';

interface VtIocRow {
  id: string;
  iocType: string;
  normalizedValue: string;
  originalValue: string;
  sourceName: string;
  verdict: string;
  maliciousCount: number;
  suspiciousCount: number;
  harmlessCount: number;
  undetectedCount: number;
  totalEngines: number;
  scannedAt?: string | null;
}

interface VtSettings {
  urlLookupEnabled: boolean;
  cacheTtlHours: number;
  requestsPerMinutePerKey: number;
  keyStatus: {
    primaryConfigured: boolean;
    fallbackConfigured: boolean;
  };
}

export default function IocScannerPage() {
  const [activeTab, setActiveTab] = useState<'UPLOAD' | 'SCAN' | 'SETTINGS'>('UPLOAD');
  const [userRole, setUserRole] = useState<string>('ANALYST');

  // Upload state
  const [file, setFile] = useState<File | null>(null);
  const [pastedText, setPastedText] = useState('');
  const [extracting, setExtracting] = useState(false);

  // Scan state
  const [iocs, setIocs] = useState<VtIocRow[]>([]);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [categoryFilter, setCategoryFilter] = useState<string>('all');
  const [scanning, setScanning] = useState(false);
  const [exporting, setExporting] = useState(false);

  // Settings state
  const [settings, setSettings] = useState<VtSettings | null>(null);
  const [savingSettings, setSavingSettings] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const isAdmin = userRole === 'ADMIN' || userRole === 'SUPER_ADMIN';

  useEffect(() => {
    (async () => {
      try {
        const [meRes, iocsRes, settingsRes] = await Promise.all([
          fetch('/api/auth/me'),
          fetch('/api/vt/extract'),
          fetch('/api/vt/settings'),
        ]);
        if (meRes.ok) {
          const me = await meRes.json();
          setUserRole(me?.user?.role || 'ANALYST');
        }
        if (iocsRes.ok) {
          const data = await iocsRes.json();
          setIocs(data.iocs || []);
        }
        if (settingsRes.ok) {
          const s = await settingsRes.json();
          setSettings(s);
        }
      } catch {
        // Ignore initial load errors
      }
    })();
  }, []);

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
        res = await fetch('/api/vt/extract', { method: 'POST', body: fd });
      } else {
        res = await fetch('/api/vt/extract', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ text: pastedText, sourceName: 'pasted-text' }),
        });
      }
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Extraction failed');

      // Merge newly extracted IOCs at top
      const newRows: VtIocRow[] = data.iocs || [];
      setIocs((prev) => {
        const map = new Map<string, VtIocRow>();
        for (const r of newRows) map.set(r.id, r);
        for (const r of prev) if (!map.has(r.id)) map.set(r.id, r);
        return Array.from(map.values());
      });
      setFile(null);
      setPastedText('');
      setNotice(`Extracted ${data.extractedCount} distinct IOC(s) locally (MITRE ATT&CK TTP IDs excluded).`);
      setActiveTab('SCAN');
    } catch (err: any) {
      setError(err.message || 'Failed to extract IOCs');
    } finally {
      setExtracting(false);
    }
  }

  async function handleRemoveRow(id: string) {
    setError(null);
    try {
      const res = await fetch(`/api/vt/extract?id=${encodeURIComponent(id)}`, {
        method: 'DELETE',
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || 'Failed to delete IOC');
      }
      setIocs((prev) => prev.filter((r) => r.id !== id));
      setSelectedIds((prev) => {
        const next = new Set(prev);
        next.delete(id);
        return next;
      });
    } catch (err: any) {
      setError(err.message || 'Failed to delete IOC from database');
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

  const visibleIocs =
    categoryFilter === 'all' ? iocs : iocs.filter((r) => r.iocType === categoryFilter);

  async function handleProceedScan() {
    if (visibleIocs.length === 0) {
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
        body: JSON.stringify({ iocIds: visibleIocs.map((r) => r.id) }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'VirusTotal scan failed');
      const updatedMap = new Map<string, VtIocRow>(
        (data.results || []).map((r: VtIocRow) => [r.id, r])
      );
      setIocs((prev) => prev.map((r) => updatedMap.get(r.id) || r));
      setNotice(`Processed ${data.scannedCount} IOC(s) against VirusTotal.`);
    } catch (err: any) {
      setError(err.message || 'Scan failed');
    } finally {
      setScanning(false);
    }
  }

  async function handleExport(format: 'csv' | 'xlsx', scope: 'all' | 'selected') {
    setExporting(true);
    setError(null);
    try {
      const res = await fetch('/api/vt/export', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          format,
          scope,
          category: categoryFilter,
          iocIds: scope === 'selected' ? Array.from(selectedIds) : undefined,
        }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || 'Export failed');
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `threatledger-vt-iocs-${scope}.${format}`;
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
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to save settings');
      setSettings(data);
      setNotice('VirusTotal scanner settings saved.');
    } catch (err: any) {
      setError(err.message || 'Failed to save settings');
    } finally {
      setSavingSettings(false);
    }
  }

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
            Extract IOCs locally, review and remove candidates, query VirusTotal ratings, and export verdicts.
          </p>
        </div>

        {/* Compact 3-View Tabs */}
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
            Scan ({iocs.length})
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
              Original files are parsed in memory and discarded immediately. MITRE ATT&amp;CK TTP identifiers (e.g.,{' '}
              <code className="text-emerald-300">T1059.001</code>) are automatically excluded and never sent to VirusTotal.
            </span>
          </div>

          <div className="space-y-2">
            <label className="block text-xs font-semibold text-slate-300">
              Upload Report / Indicator File (PDF, DOCX, XLSX, TXT, LOG, MD, CSV, JSON, YAML, XML, HTML, EML)
            </label>
            <input
              type="file"
              accept=".pdf,.docx,.txt,.log,.md,.csv,.tsv,.json,.jsonl,.yaml,.yml,.xml,.html,.eml,.xlsx,.xlsm,.xls"
              onChange={(e) => setFile(e.target.files?.[0] || null)}
              className="block w-full text-xs text-slate-300 file:mr-4 file:py-2 file:px-4 file:rounded-lg file:border-0 file:text-xs file:font-semibold file:bg-slate-800 file:text-emerald-400 hover:file:bg-slate-700"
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
              placeholder="Paste threat report text, defanged URLs (hxxps://...), IPs, domains, or hashes..."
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
                Extracting IOCs...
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
              Submitting a URL sends that URL to VirusTotal for lookup. Remove any unwanted IOCs below before clicking{' '}
              <strong>Proceed to VirusTotal</strong>.
            </span>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              {['all', 'ipv4', 'domain', 'url', 'md5', 'sha1', 'sha256'].map((cat) => (
                <button
                  key={cat}
                  type="button"
                  onClick={() => setCategoryFilter(cat)}
                  className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold uppercase cursor-pointer border ${
                    categoryFilter === cat
                      ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40'
                      : 'bg-[#0a101f] text-slate-400 border-slate-800 hover:text-white'
                  }`}
                >
                  {cat}
                </button>
              ))}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={handleProceedScan}
                disabled={scanning || visibleIocs.length === 0}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-emerald-500 hover:bg-emerald-400 disabled:opacity-50 text-slate-950 font-bold text-xs cursor-pointer"
              >
                {scanning ? (
                  <>
                    <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                    Scanning...
                  </>
                ) : (
                  <>
                    <ScanSearch className="w-3.5 h-3.5" />
                    Proceed to VirusTotal ({visibleIocs.length})
                  </>
                )}
              </button>

              <button
                type="button"
                disabled={exporting || iocs.length === 0}
                onClick={() => handleExport('csv', 'all')}
                className="inline-flex items-center gap-1 px-3 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 disabled:opacity-50 text-slate-200 text-xs font-medium border border-slate-700 cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
                All CSV
              </button>
              <button
                type="button"
                disabled={exporting || iocs.length === 0}
                onClick={() => handleExport('xlsx', 'all')}
                className="inline-flex items-center gap-1 px-3 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 disabled:opacity-50 text-slate-200 text-xs font-medium border border-slate-700 cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
                All XLSX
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
            </div>
          </div>

          <div className="rounded-xl bg-[#0a101f] border border-slate-800 overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead className="bg-slate-950/80 text-slate-400 border-b border-slate-800">
                <tr>
                  <th className="px-3 py-2.5 w-8">Sel</th>
                  <th className="px-3 py-2.5">Type</th>
                  <th className="px-3 py-2.5">IOC Value</th>
                  <th className="px-3 py-2.5">Verdict</th>
                  <th className="px-3 py-2.5">Malicious</th>
                  <th className="px-3 py-2.5">Suspicious</th>
                  <th className="px-3 py-2.5">Harmless</th>
                  <th className="px-3 py-2.5">Undetected</th>
                  <th className="px-3 py-2.5">Total</th>
                  <th className="px-3 py-2.5 text-right">Remove</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {visibleIocs.length === 0 ? (
                  <tr>
                    <td colSpan={10} className="px-4 py-8 text-center text-slate-500">
                      No IOCs extracted yet. Go to the Upload tab to extract IOCs from a file or text.
                    </td>
                  </tr>
                ) : (
                  visibleIocs.map((row) => (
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
                      <td className="px-3 py-2 text-rose-400 font-semibold">{row.maliciousCount}</td>
                      <td className="px-3 py-2 text-amber-400">{row.suspiciousCount}</td>
                      <td className="px-3 py-2 text-emerald-400">{row.harmlessCount}</td>
                      <td className="px-3 py-2 text-slate-400">{row.undetectedCount}</td>
                      <td className="px-3 py-2 text-slate-200 font-semibold">{row.totalEngines}</td>
                      <td className="px-3 py-2 text-right">
                        <button
                          type="button"
                          onClick={() => handleRemoveRow(row.id)}
                          title="Remove IOC before scanning"
                          className="p-1 rounded hover:bg-rose-950/60 text-slate-400 hover:text-rose-400 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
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
