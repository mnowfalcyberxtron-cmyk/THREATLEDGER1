import * as XLSX from 'xlsx';

export type VtIocType = 'ipv4' | 'domain' | 'url' | 'md5' | 'sha1' | 'sha256';

export interface ExtractedIoc {
  iocType: VtIocType;
  normalizedValue: string;
  originalValue: string;
}

const ATTACK_TTP_RE = /^(?:T\d{4}(?:\.\d{3})?|TA\d{4}|[SGMCD]\d{4})$/i;

export function isAttackTechniqueIoc(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed) return false;
  return ATTACK_TTP_RE.test(trimmed);
}

export function refangText(raw: string): string {
  return raw
    .replace(/hxxps?:\/\//gi, (m) => (m.toLowerCase().startsWith('hxxps') ? 'https://' : 'http://'))
    .replace(/\[\.\]|\(\.\)/g, '.')
    .replace(/\[:\]/g, ':');
}

function isValidIpv4(ip: string): boolean {
  const parts = ip.split('.');
  if (parts.length !== 4) return false;
  return parts.every((p) => {
    if (!/^\d{1,3}$/.test(p)) return false;
    const n = Number(p);
    return n >= 0 && n <= 255;
  });
}

function isPrivateOrReservedIpv4(ip: string): boolean {
  const [a, b] = ip.split('.').map(Number);
  if (a === 10 || a === 127 || a === 0) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  return false;
}

export function extractIocsFromText(rawText: string): ExtractedIoc[] {
  const text = refangText(rawText || '');
  const seen = new Set<string>();
  const results: ExtractedIoc[] = [];

  const add = (iocType: VtIocType, originalValue: string, normalizedValue: string) => {
    if (!normalizedValue || isAttackTechniqueIoc(normalizedValue)) return;
    const key = `${iocType}:${normalizedValue}`;
    if (seen.has(key)) return;
    seen.add(key);
    results.push({ iocType, originalValue, normalizedValue });
  };

  // 1. Hashes (SHA256, SHA1, MD5)
  for (const m of text.matchAll(/\b[a-fA-F0-9]{64}\b/g)) {
    add('sha256', m[0], m[0].toLowerCase());
  }
  for (const m of text.matchAll(/\b[a-fA-F0-9]{40}\b/g)) {
    add('sha1', m[0], m[0].toLowerCase());
  }
  for (const m of text.matchAll(/\b[a-fA-F0-9]{32}\b/g)) {
    add('md5', m[0], m[0].toLowerCase());
  }

  // 2. URLs
  const urlHosts = new Set<string>();
  for (const m of text.matchAll(/\bhttps?:\/\/[^\s"'<>\]\)]+/gi)) {
    const cleaned = m[0].replace(/[.,;:!?]+$/, '');
    try {
      const parsed = new URL(cleaned);
      if (parsed.hostname && !isAttackTechniqueIoc(parsed.hostname)) {
        urlHosts.add(parsed.hostname.toLowerCase());
        add('url', cleaned, cleaned);
      }
    } catch {
      // Ignore malformed URLs
    }
  }

  // 3. IPv4
  for (const m of text.matchAll(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g)) {
    const ip = m[0];
    if (isValidIpv4(ip) && !isPrivateOrReservedIpv4(ip)) {
      add('ipv4', ip, ip);
    }
  }

  // 4. Domains (excluding TTPs, file extensions, and pure numbers)
  const COMMON_NON_DOMAINS = new Set(['exe', 'dll', 'pdf', 'txt', 'csv', 'xlsx', 'docx', 'json', 'yaml', 'yml', 'log', 'zip', 'png', 'jpg']);
  for (const m of text.matchAll(/\b(?:[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.)+[a-zA-Z]{2,24}\b/g)) {
    const domain = m[0].toLowerCase();
    const tld = domain.split('.').pop() || '';
    if (COMMON_NON_DOMAINS.has(tld)) continue;
    if (isAttackTechniqueIoc(domain)) continue;
    if (urlHosts.has(domain)) continue;
    add('domain', m[0], domain);
  }

  return results;
}

export async function extractTextFromUploadedBuffer(filename: string, buffer: Buffer): Promise<string> {
  const lower = filename.toLowerCase();
  if (lower.endsWith('.pdf')) {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const pdfParse = require('pdf-parse');
    const parsed = await pdfParse(buffer);
    return String(parsed?.text || '');
  }
  if (lower.endsWith('.docx')) {
    const mammoth = await import('mammoth');
    const res = await mammoth.extractRawText({ buffer });
    return String(res?.value || '');
  }
  if (lower.endsWith('.xlsx') || lower.endsWith('.xlsm') || lower.endsWith('.xls')) {
    const wb = XLSX.read(buffer, { type: 'buffer' });
    const chunks: string[] = [];
    for (const sheetName of wb.SheetNames) {
      const ws = wb.Sheets[sheetName];
      if (!ws) continue;
      chunks.push(XLSX.utils.sheet_to_csv(ws));
    }
    return chunks.join('\n');
  }
  return buffer.toString('utf-8');
}
