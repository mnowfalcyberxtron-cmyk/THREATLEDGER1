import * as XLSX from 'xlsx';
import JSZip from 'jszip';
import zlib from 'node:zlib';
import { Readable } from 'node:stream';
import tar from 'tar-stream';

export type VtIocType = 'ipv4' | 'ipv6' | 'domain' | 'url' | 'md5' | 'sha1' | 'sha256';

export interface ExtractedIoc {
  iocType: VtIocType;
  normalizedValue: string;
  originalValue: string;
  iocCategory?: string | null;
}

const VALID_IOC_TYPES = new Set<VtIocType>(['ipv4', 'ipv6', 'domain', 'url', 'md5', 'sha1', 'sha256']);
const ATTACK_TTP_RE = /^(?:T\d{4}(?:\.\d{3})?|TA\d{4}|[SGMCD]\d{4})$/i;
const MAX_ARCHIVE_MEMBERS = 50;
const MAX_ARCHIVE_BYTES = 20 * 1024 * 1024; // 20 MB

const IOC_VALUE_HEADERS = new Set([
  'ioc',
  'ioc value',
  'ioc_value',
  'indicator',
  'indicator value',
  'indicator_value',
  'value',
  'observable',
  'artifact',
]);

const IOC_TYPE_HEADERS = new Set([
  'ioc type',
  'ioc_type',
  'type',
  'indicator type',
  'indicator_type',
  'kind',
]);

const IOC_CATEGORY_HEADERS = new Set([
  'ioc category',
  'ioc_category',
  'category',
  'group',
  'threat group',
  'threat actor',
  'threat_actor',
  'actor',
  'family',
  'malware',
  'malware family',
  'campaign',
  'tag',
]);

export function refangText(raw: string): string {
  return raw
    .replace(/hxxps?:\/\//gi, (m) => (m.toLowerCase().startsWith('hxxps') ? 'https://' : 'http://'))
    .replace(/\[\.\]|\(\.\)/g, '.')
    .replace(/\[:\]/g, ':');
}

export function isAttackTechniqueIoc(value: string): boolean {
  const refanged = refangText(value).trim();
  if (!refanged) return false;
  return ATTACK_TTP_RE.test(refanged);
}

function normalizeHeader(h: unknown): string {
  return String(h ?? '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
}

function normalizeCategory(raw: unknown): string | null {
  const val = String(raw ?? '').trim().replace(/\s+/g, ' ');
  if (!val) return null;
  return val.slice(0, 100);
}

function normalizeExplicitIocType(raw: unknown): VtIocType | null {
  const t = String(raw ?? '').trim().toLowerCase().replace(/[\s_-]+/g, '');
  if (!t) return null;
  if (t === 'ip' || t === 'ipv4' || t === 'ipv4addr' || t === 'ipaddress') return 'ipv4';
  if (t === 'ipv6' || t === 'ipv6addr') return 'ipv6';
  if (t === 'domain' || t === 'hostname' || t === 'fqdn' || t === 'host') return 'domain';
  if (t === 'url' || t === 'uri' || t === 'link') return 'url';
  if (t === 'md5') return 'md5';
  if (t === 'sha1') return 'sha1';
  if (t === 'sha256') return 'sha256';
  if (VALID_IOC_TYPES.has(t as VtIocType)) return t as VtIocType;
  return null;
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

function isReservedIpv6(ip: string): boolean {
  const lower = ip.toLowerCase();
  return lower === '::1' || lower === '::' || lower.startsWith('fe80:') || lower.startsWith('fc') || lower.startsWith('fd');
}

function detectSingleIoc(rawValue: string, explicitType?: VtIocType | null): ExtractedIoc | null {
  const originalValue = rawValue.trim();
  if (!originalValue) return null;
  const refanged = refangText(originalValue).trim();
  if (!refanged || isAttackTechniqueIoc(refanged)) return null;

  if (/^[a-fA-F0-9]{64}$/.test(refanged)) {
    return { iocType: 'sha256', originalValue, normalizedValue: refanged.toLowerCase() };
  }
  if (/^[a-fA-F0-9]{40}$/.test(refanged)) {
    return { iocType: 'sha1', originalValue, normalizedValue: refanged.toLowerCase() };
  }
  if (/^[a-fA-F0-9]{32}$/.test(refanged)) {
    return { iocType: 'md5', originalValue, normalizedValue: refanged.toLowerCase() };
  }
  if (/^https?:\/\/\S+$/i.test(refanged)) {
    const cleaned = refanged.replace(/[.,;:!?]+$/, '');
    try {
      const parsed = new URL(cleaned);
      if (parsed.hostname && !isAttackTechniqueIoc(parsed.hostname)) {
        return { iocType: 'url', originalValue, normalizedValue: cleaned };
      }
    } catch {
      // fall through
    }
  }
  if (isValidIpv4(refanged)) {
    if (isPrivateOrReservedIpv4(refanged)) return null;
    return { iocType: 'ipv4', originalValue, normalizedValue: refanged };
  }
  if (/^(?:[0-9a-fA-F]{1,4}:){2,7}[0-9a-fA-F]{1,4}$/.test(refanged)) {
    if (isReservedIpv6(refanged)) return null;
    return { iocType: 'ipv6', originalValue, normalizedValue: refanged.toLowerCase() };
  }
  const domainCandidate = refanged.toLowerCase().replace(/[.,;:!?]+$/, '');
  if (
    /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24}$/.test(domainCandidate) &&
    !isAttackTechniqueIoc(domainCandidate)
  ) {
    if (explicitType === 'url') {
      return { iocType: 'url', originalValue, normalizedValue: `http://${domainCandidate}` };
    }
    return { iocType: 'domain', originalValue, normalizedValue: domainCandidate };
  }
  return null;
}

export function extractIocsFromText(rawText: string, defaultCategory?: string | null): ExtractedIoc[] {
  const text = refangText(rawText || '');
  const cat = normalizeCategory(defaultCategory);
  const seen = new Map<string, ExtractedIoc>();

  const add = (iocType: VtIocType, originalValue: string, normalizedValue: string, rowCategory?: string | null) => {
    if (!normalizedValue || isAttackTechniqueIoc(normalizedValue)) return;
    const key = `${iocType}:${normalizedValue}`;
    const existing = seen.get(key);
    const nextCat = rowCategory ?? cat ?? null;
    if (existing) {
      if (!existing.iocCategory && nextCat) existing.iocCategory = nextCat;
      return;
    }
    seen.set(key, { iocType, originalValue, normalizedValue, iocCategory: nextCat });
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

  // 4. IPv6
  for (const m of text.matchAll(/\b(?:[0-9a-fA-F]{1,4}:){2,7}[0-9a-fA-F]{1,4}\b/g)) {
    const ip = m[0].toLowerCase();
    if (!isReservedIpv6(ip)) {
      add('ipv6', m[0], ip);
    }
  }

  // 5. Domains (excluding TTPs, file extensions, and pure numbers)
  const COMMON_NON_DOMAINS = new Set(['exe', 'dll', 'pdf', 'txt', 'csv', 'xlsx', 'docx', 'pptx', 'json', 'yaml', 'yml', 'log', 'zip', 'tar', 'gz', 'tgz', 'png', 'jpg']);
  for (const m of text.matchAll(/\b(?:[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.)+[a-zA-Z]{2,24}\b/g)) {
    const domain = m[0].toLowerCase();
    const tld = domain.split('.').pop() || '';
    if (COMMON_NON_DOMAINS.has(tld)) continue;
    if (isAttackTechniqueIoc(domain)) continue;
    if (urlHosts.has(domain)) continue;
    add('domain', m[0], domain);
  }

  return Array.from(seen.values());
}

/**
 * Extracts IOCs from tabular Excel/CSV sheets while preserving structured
 * `IOC Type` and `ioc category` columns (e.g. "Artex").
 */
export function extractIocsFromWorkbook(
  wb: XLSX.WorkBook,
  defaultCategory?: string | null
): ExtractedIoc[] {
  const fallbackCat = normalizeCategory(defaultCategory);
  const seen = new Map<string, ExtractedIoc>();

  const addItem = (item: ExtractedIoc) => {
    const key = `${item.iocType}:${item.normalizedValue}`;
    const existing = seen.get(key);
    if (existing) {
      if (!existing.iocCategory && item.iocCategory) {
        existing.iocCategory = item.iocCategory;
      }
      return;
    }
    seen.set(key, item);
  };

  for (const sheetName of wb.SheetNames) {
    const ws = wb.Sheets[sheetName];
    if (!ws) continue;

    const matrix = XLSX.utils.sheet_to_json<unknown[]>(ws, {
      header: 1,
      defval: '',
      blankrows: false,
    });
    if (matrix.length === 0) continue;

    // Locate header row within the first 5 rows
    let headerIdx = -1;
    let iocCol = -1;
    let typeCol = -1;
    let catCol = -1;

    for (let r = 0; r < Math.min(5, matrix.length); r++) {
      const row = matrix[r] || [];
      let foundIoc = -1;
      let foundType = -1;
      let foundCat = -1;

      for (let c = 0; c < row.length; c++) {
        const h = normalizeHeader(row[c]);
        if (!h) continue;
        if (foundIoc === -1 && IOC_VALUE_HEADERS.has(h)) foundIoc = c;
        else if (foundType === -1 && IOC_TYPE_HEADERS.has(h)) foundType = c;
        else if (foundCat === -1 && IOC_CATEGORY_HEADERS.has(h)) foundCat = c;
      }

      if (foundIoc !== -1) {
        headerIdx = r;
        iocCol = foundIoc;
        typeCol = foundType;
        catCol = foundCat;
        break;
      }
    }

    if (headerIdx !== -1 && iocCol !== -1) {
      for (let r = headerIdx + 1; r < matrix.length; r++) {
        const row = matrix[r] || [];
        const rawIoc = String(row[iocCol] ?? '').trim();
        if (!rawIoc) continue;

        const explicitType = typeCol !== -1 ? normalizeExplicitIocType(row[typeCol]) : null;
        const rowCat =
          catCol !== -1 ? normalizeCategory(row[catCol]) ?? fallbackCat : fallbackCat;

        const single = detectSingleIoc(rawIoc, explicitType);
        if (single) {
          addItem({ ...single, iocCategory: rowCat });
        } else {
          // Handle cells containing multiple IOCs or embedded text
          for (const extracted of extractIocsFromText(rawIoc, rowCat)) {
            addItem(extracted);
          }
        }
      }
    } else {
      // Fallback: unstructured sheet → extract from CSV text
      const csvText = XLSX.utils.sheet_to_csv(ws);
      for (const extracted of extractIocsFromText(csvText, fallbackCat)) {
        addItem(extracted);
      }
    }
  }

  return Array.from(seen.values());
}

function stripRtf(rtf: string): string {
  return rtf
    .replace(/\\par[d]?/g, '\n')
    .replace(/\\'[0-9a-fA-F]{2}/g, ' ')
    .replace(/\\[a-zA-Z]+-?\d* ?/g, ' ')
    .replace(/[{}]/g, ' ');
}

function stripXmlTags(xml: string): string {
  return xml.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
}

async function parseTarBuffer(tarBuffer: Buffer): Promise<string> {
  return new Promise((resolve, reject) => {
    const extract = tar.extract();
    const chunks: string[] = [];
    let memberCount = 0;
    let totalBytes = 0;

    extract.on('entry', (header, stream, next) => {
      memberCount++;
      if (memberCount > MAX_ARCHIVE_MEMBERS || header.name.includes('..')) {
        stream.resume();
        next();
        return;
      }
      const bufs: Buffer[] = [];
      stream.on('data', (chunk: unknown) => {
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
        totalBytes += buf.length;
        if (totalBytes <= MAX_ARCHIVE_BYTES) bufs.push(buf);
      });
      stream.on('end', () => {
        if (header.type === 'file' && bufs.length > 0) {
          chunks.push(Buffer.concat(bufs).toString('utf-8'));
        }
        next();
      });
      stream.on('error', next);
    });

    extract.on('finish', () => resolve(chunks.join('\n')));
    extract.on('error', reject);
    Readable.from(tarBuffer).pipe(extract);
  });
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

  if (lower.endsWith('.pptx')) {
    const zip = await JSZip.loadAsync(buffer);
    const texts: string[] = [];
    const slideFiles = Object.keys(zip.files).filter(
      (name) =>
        (name.startsWith('ppt/slides/slide') || name.startsWith('ppt/notesSlides/notesSlide')) &&
        name.endsWith('.xml')
    );
    for (const name of slideFiles.slice(0, MAX_ARCHIVE_MEMBERS)) {
      const xml = await zip.files[name].async('string');
      texts.push(stripXmlTags(xml));
    }
    return texts.join('\n');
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

  if (lower.endsWith('.zip')) {
    const zip = await JSZip.loadAsync(buffer);
    const texts: string[] = [];
    let count = 0;
    let totalBytes = 0;
    for (const [name, entry] of Object.entries(zip.files)) {
      if (entry.dir || name.includes('..')) continue;
      if (++count > MAX_ARCHIVE_MEMBERS) break;
      const contentBuf = await entry.async('nodebuffer');
      totalBytes += contentBuf.length;
      if (totalBytes > MAX_ARCHIVE_BYTES) break;
      texts.push(contentBuf.toString('utf-8'));
    }
    return texts.join('\n');
  }

  if (lower.endsWith('.tgz') || lower.endsWith('.tar.gz')) {
    const gunzipped = zlib.gunzipSync(buffer, { maxOutputLength: MAX_ARCHIVE_BYTES });
    return parseTarBuffer(gunzipped);
  }

  if (lower.endsWith('.tar')) {
    return parseTarBuffer(buffer);
  }

  if (lower.endsWith('.gz')) {
    const gunzipped = zlib.gunzipSync(buffer, { maxOutputLength: MAX_ARCHIVE_BYTES });
    return gunzipped.toString('utf-8');
  }

  if (lower.endsWith('.rtf')) {
    return stripRtf(buffer.toString('utf-8'));
  }

  return buffer.toString('utf-8');
}

export async function extractIocsFromUploadedBuffer(
  filename: string,
  buffer: Buffer,
  defaultCategory?: string | null
): Promise<ExtractedIoc[]> {
  const lower = filename.toLowerCase();
  if (lower.endsWith('.xlsx') || lower.endsWith('.xlsm') || lower.endsWith('.xls')) {
    const wb = XLSX.read(buffer, { type: 'buffer' });
    return extractIocsFromWorkbook(wb, defaultCategory);
  }
  if (lower.endsWith('.csv') || lower.endsWith('.tsv')) {
    const text = buffer.toString('utf-8');
    const wb = XLSX.read(text, { type: 'string' });
    return extractIocsFromWorkbook(wb, defaultCategory);
  }
  const text = await extractTextFromUploadedBuffer(filename, buffer);
  return extractIocsFromText(text, defaultCategory);
}
