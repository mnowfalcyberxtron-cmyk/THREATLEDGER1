import * as XLSX from 'xlsx';
import JSZip from 'jszip';

export interface VtExportRow {
  iocType: string;
  iocCategory?: string | null;
  normalizedValue: string;
  originalValue: string;
  sourceName: string;
  verdict: string;
  maliciousCount: number;
  suspiciousCount: number;
  harmlessCount: number;
  undetectedCount: number;
  timeoutCount?: number;
  failureCount?: number;
  totalEngines: number;
  vtReportUrl?: string | null;
  scannedAt?: string | Date | null;
}

function escapeCsvCell(val: unknown): string {
  const s = val == null ? '' : String(val);
  if (/[",\r\n]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

function safeFileSlug(name: string): string {
  return (
    name
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9._-]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 60) || 'uncategorized'
  );
}

export function buildVtCsv(rows: VtExportRow[]): string {
  const headers = [
    'IOC Type',
    'IOC Category',
    'IOC Value',
    'Original Value',
    'Source',
    'VT Verdict',
    'Malicious',
    'Suspicious',
    'Harmless',
    'Undetected',
    'Timeout',
    'Failure',
    'Total Engines',
    'VT Report Link',
    'Scanned At',
  ];

  const lines = [headers.map(escapeCsvCell).join(',')];
  for (const r of rows) {
    lines.push(
      [
        r.iocType.toUpperCase(),
        r.iocCategory || 'Uncategorized',
        r.normalizedValue,
        r.originalValue,
        r.sourceName,
        r.verdict,
        r.maliciousCount,
        r.suspiciousCount,
        r.harmlessCount,
        r.undetectedCount,
        r.timeoutCount ?? 0,
        r.failureCount ?? 0,
        r.totalEngines,
        r.vtReportUrl || '',
        r.scannedAt ? new Date(r.scannedAt).toISOString() : '',
      ]
        .map(escapeCsvCell)
        .join(',')
    );
  }
  return lines.join('\r\n');
}

export function buildVtXlsxBuffer(rows: VtExportRow[]): Buffer {
  const wb = XLSX.utils.book_new();
  const mapRow = (r: VtExportRow) => ({
    'IOC Type': r.iocType.toUpperCase(),
    'IOC Category': r.iocCategory || 'Uncategorized',
    'IOC Value': r.normalizedValue,
    'Original Value': r.originalValue,
    Source: r.sourceName,
    'VT Verdict': r.verdict,
    Malicious: r.maliciousCount,
    Suspicious: r.suspiciousCount,
    Harmless: r.harmlessCount,
    Undetected: r.undetectedCount,
    Timeout: r.timeoutCount ?? 0,
    Failure: r.failureCount ?? 0,
    'Total Engines': r.totalEngines,
    'VT Report Link': r.vtReportUrl || '',
    'Scanned At': r.scannedAt ? new Date(r.scannedAt).toISOString() : '',
  });

  // Summary by IOC Category sheet
  const catSummaryMap = new Map<
    string,
    { 'IOC Category': string; Total: number; Malicious: number; Suspicious: number; Harmless: number; Undetected: number; Pending: number; Error: number }
  >();
  for (const r of rows) {
    const label = r.iocCategory || 'Uncategorized';
    if (!catSummaryMap.has(label)) {
      catSummaryMap.set(label, {
        'IOC Category': label,
        Total: 0,
        Malicious: 0,
        Suspicious: 0,
        Harmless: 0,
        Undetected: 0,
        Pending: 0,
        Error: 0,
      });
    }
    const e = catSummaryMap.get(label)!;
    e.Total += 1;
    if (r.verdict === 'MALICIOUS') e.Malicious += 1;
    else if (r.verdict === 'SUSPICIOUS') e.Suspicious += 1;
    else if (r.verdict === 'HARMLESS') e.Harmless += 1;
    else if (r.verdict === 'UNDETECTED') e.Undetected += 1;
    else if (r.verdict === 'PENDING') e.Pending += 1;
    else e.Error += 1;
  }
  const summarySheet = XLSX.utils.json_to_sheet(Array.from(catSummaryMap.values()));
  XLSX.utils.book_append_sheet(wb, summarySheet, 'Category Summary');

  const allSheet = XLSX.utils.json_to_sheet(rows.map(mapRow));
  XLSX.utils.book_append_sheet(wb, allSheet, 'All IOCs');

  // Sheets grouped by IOC Type
  const byType = new Map<string, VtExportRow[]>();
  for (const r of rows) {
    const t = r.iocType.toUpperCase();
    if (!byType.has(t)) byType.set(t, []);
    byType.get(t)!.push(r);
  }
  for (const [t, tRows] of byType.entries()) {
    const ws = XLSX.utils.json_to_sheet(tRows.map(mapRow));
    XLSX.utils.book_append_sheet(wb, ws, t.slice(0, 31));
  }

  // Sheets grouped by IOC Category (when non-default categories exist)
  const byIocCat = new Map<string, VtExportRow[]>();
  for (const r of rows) {
    if (!r.iocCategory) continue;
    const key = r.iocCategory;
    if (!byIocCat.has(key)) byIocCat.set(key, []);
    byIocCat.get(key)!.push(r);
  }
  const usedNames = new Set(wb.SheetNames.map((n) => n.toLowerCase()));
  for (const [cat, cRows] of byIocCat.entries()) {
    let sheetName = `CAT_${cat}`.replace(/[\\/?*\[\]:]/g, '_').slice(0, 31);
    if (usedNames.has(sheetName.toLowerCase())) {
      sheetName = `${sheetName.slice(0, 27)}_${usedNames.size}`;
    }
    usedNames.add(sheetName.toLowerCase());
    const ws = XLSX.utils.json_to_sheet(cRows.map(mapRow));
    XLSX.utils.book_append_sheet(wb, ws, sheetName);
  }

  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
}

export async function buildVtAllZipBuffer(rows: VtExportRow[]): Promise<Buffer> {
  const zip = new JSZip();
  zip.file('all-iocs.csv', buildVtCsv(rows));
  zip.file('all-iocs.xlsx', buildVtXlsxBuffer(rows));

  const byType = new Map<string, VtExportRow[]>();
  const byIocCat = new Map<string, VtExportRow[]>();
  for (const r of rows) {
    const t = r.iocType.toLowerCase();
    if (!byType.has(t)) byType.set(t, []);
    byType.get(t)!.push(r);

    const c = r.iocCategory || 'Uncategorized';
    if (!byIocCat.has(c)) byIocCat.set(c, []);
    byIocCat.get(c)!.push(r);
  }

  for (const [t, tRows] of byType.entries()) {
    zip.file(`by-ioc-type/${safeFileSlug(t)}.csv`, buildVtCsv(tRows));
  }
  for (const [c, cRows] of byIocCat.entries()) {
    zip.file(`by-ioc-category/${safeFileSlug(c)}.csv`, buildVtCsv(cRows));
  }

  return zip.generateAsync({ type: 'nodebuffer' });
}
