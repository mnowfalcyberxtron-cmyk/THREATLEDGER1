import * as XLSX from 'xlsx';
import JSZip from 'jszip';

export interface VtExportRow {
  iocType: string;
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

export function buildVtCsv(rows: VtExportRow[]): string {
  const headers = [
    'Category',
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
    Category: r.iocType.toUpperCase(),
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

  const allSheet = XLSX.utils.json_to_sheet(rows.map(mapRow));
  XLSX.utils.book_append_sheet(wb, allSheet, 'All IOCs');

  const byCategory = new Map<string, VtExportRow[]>();
  for (const r of rows) {
    const cat = r.iocType.toUpperCase();
    if (!byCategory.has(cat)) byCategory.set(cat, []);
    byCategory.get(cat)!.push(r);
  }
  for (const [cat, catRows] of byCategory.entries()) {
    const ws = XLSX.utils.json_to_sheet(catRows.map(mapRow));
    XLSX.utils.book_append_sheet(wb, ws, cat.slice(0, 31));
  }

  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
}

export async function buildVtAllZipBuffer(rows: VtExportRow[]): Promise<Buffer> {
  const zip = new JSZip();
  zip.file('all-iocs.csv', buildVtCsv(rows));
  zip.file('all-iocs.xlsx', buildVtXlsxBuffer(rows));

  const byCategory = new Map<string, VtExportRow[]>();
  for (const r of rows) {
    const cat = r.iocType.toLowerCase();
    if (!byCategory.has(cat)) byCategory.set(cat, []);
    byCategory.get(cat)!.push(r);
  }
  for (const [cat, catRows] of byCategory.entries()) {
    zip.file(`categories/${cat}.csv`, buildVtCsv(catRows));
  }

  return zip.generateAsync({ type: 'nodebuffer' });
}
