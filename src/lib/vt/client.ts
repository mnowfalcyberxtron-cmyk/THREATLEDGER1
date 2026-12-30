import { VtIocType, isAttackTechniqueIoc } from './extractor';

export interface VtEngineRatings {
  verdict: 'MALICIOUS' | 'SUSPICIOUS' | 'HARMLESS' | 'UNDETECTED' | 'ERROR' | 'SKIPPED';
  malicious: number;
  suspicious: number;
  harmless: number;
  undetected: number;
  timeout: number;
  failure: number;
  totalEngines: number;
  vtReportUrl?: string;
  rateLimited?: boolean;
  limitType?: 'DAILY' | 'MINUTE';
  retryAfterMs?: number;
  keyInvalid?: boolean;
  httpStatus?: number;
  raw?: any;
  error?: string;
}

export interface VtKeyConfig {
  primaryConfigured: boolean;
  fallbackConfigured: boolean;
  totalKeysConfigured: number;
  laneIds: string[];
}

export interface VtKeyLane {
  laneId: string;
  apiKey: string;
}

const KEY_ENV_NAMES = [
  'VT_API_KEY',
  'VT_API_FALLBACK_KEY',
  'VT_API_KEY_2',
  'VT_API_KEY_3',
  'VT_API_KEY_4',
  'VT_API_KEY_5',
  'VT_API_KEY_6',
  'VT_API_KEY_7',
  'VT_API_KEY_8',
  'VT_API_KEY_9',
  'VT_API_KEY_10',
  'VT_API_KEY_11',
  'VT_API_KEY_12',
];

export function getAuthorizedVtKeyLanes(): VtKeyLane[] {
  const seen = new Set<string>();
  const lanes: VtKeyLane[] = [];
  for (const name of KEY_ENV_NAMES) {
    const val = process.env[name]?.trim();
    if (val && !seen.has(val)) {
      seen.add(val);
      lanes.push({ laneId: `key-${lanes.length + 1}`, apiKey: val });
    }
  }
  return lanes;
}

export function getAuthorizedVtKeys(): string[] {
  return getAuthorizedVtKeyLanes().map((l) => l.apiKey);
}

export function getVtKeyConfigStatus(): VtKeyConfig {
  const lanes = getAuthorizedVtKeyLanes();
  return {
    primaryConfigured: Boolean(process.env.VT_API_KEY?.trim()),
    fallbackConfigured: Boolean(process.env.VT_API_FALLBACK_KEY?.trim()),
    totalKeysConfigured: lanes.length,
    laneIds: lanes.map((l) => l.laneId),
  };
}

export function encodeUrlForVt(url: string): string {
  return Buffer.from(url, 'utf-8')
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

export function buildVtGuiUrl(iocType: VtIocType, normalizedValue: string): string {
  if (iocType === 'ipv4' || iocType === 'ipv6') {
    return `https://www.virustotal.com/gui/ip-address/${encodeURIComponent(normalizedValue)}`;
  }
  if (iocType === 'domain') {
    return `https://www.virustotal.com/gui/domain/${encodeURIComponent(normalizedValue)}`;
  }
  if (iocType === 'url') {
    return `https://www.virustotal.com/gui/url/${encodeUrlForVt(normalizedValue)}`;
  }
  return `https://www.virustotal.com/gui/file/${encodeURIComponent(normalizedValue)}`;
}

export function parseVtStats(
  stats: any
): Omit<VtEngineRatings, 'raw' | 'error' | 'vtReportUrl' | 'rateLimited' | 'limitType' | 'retryAfterMs' | 'keyInvalid' | 'httpStatus'> {
  const malicious = Number(stats?.malicious || 0);
  const suspicious = Number(stats?.suspicious || 0);
  const harmless = Number(stats?.harmless || 0);
  const undetected = Number(stats?.undetected || 0);
  const timeout = Number(stats?.timeout || 0);
  const failure = Number(stats?.failure || 0) + Number(stats?.['confirmed-timeout'] || 0);
  const totalEngines = malicious + suspicious + harmless + undetected + timeout + failure;

  let verdict: VtEngineRatings['verdict'] = 'UNDETECTED';
  if (malicious > 0) verdict = 'MALICIOUS';
  else if (suspicious > 0) verdict = 'SUSPICIOUS';
  else if (harmless > 0) verdict = 'HARMLESS';

  return {
    verdict,
    malicious,
    suspicious,
    harmless,
    undetected,
    timeout,
    failure,
    totalEngines,
  };
}

export function computeNextUtcMidnightBufferMs(now = Date.now()): number {
  const d = new Date(now);
  const nextMidnight = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1, 0, 5, 0);
  return Math.max(60_000, nextMidnight - now);
}

export async function lookupIocOnVirusTotal(
  iocType: VtIocType,
  normalizedValue: string,
  options?: {
    apiKey?: string;
    requestsPerMinutePerKey?: number;
    urlLookupEnabled?: boolean;
    fetchImpl?: typeof fetch;
  }
): Promise<VtEngineRatings> {
  if (isAttackTechniqueIoc(normalizedValue)) {
    return {
      verdict: 'SKIPPED',
      malicious: 0,
      suspicious: 0,
      harmless: 0,
      undetected: 0,
      timeout: 0,
      failure: 0,
      totalEngines: 0,
      error: 'MITRE ATT&CK TTP identifiers are excluded from VirusTotal lookups.',
    };
  }

  if (iocType === 'url' && options?.urlLookupEnabled === false) {
    return {
      verdict: 'SKIPPED',
      malicious: 0,
      suspicious: 0,
      harmless: 0,
      undetected: 0,
      timeout: 0,
      failure: 0,
      totalEngines: 0,
      error: 'URL lookups are disabled in VirusTotal settings.',
    };
  }

  const apiKey = options?.apiKey || getAuthorizedVtKeys()[0];
  if (!apiKey) {
    return {
      verdict: 'ERROR',
      malicious: 0,
      suspicious: 0,
      harmless: 0,
      undetected: 0,
      timeout: 0,
      failure: 0,
      totalEngines: 0,
      error: 'VT_API_KEY is not configured on the server.',
    };
  }

  let endpoint = '';
  if (iocType === 'ipv4' || iocType === 'ipv6') {
    endpoint = `https://www.virustotal.com/api/v3/ip_addresses/${encodeURIComponent(normalizedValue)}`;
  } else if (iocType === 'domain') {
    endpoint = `https://www.virustotal.com/api/v3/domains/${encodeURIComponent(normalizedValue)}`;
  } else if (iocType === 'url') {
    endpoint = `https://www.virustotal.com/api/v3/urls/${encodeUrlForVt(normalizedValue)}`;
  } else {
    endpoint = `https://www.virustotal.com/api/v3/files/${encodeURIComponent(normalizedValue)}`;
  }

  const doFetch = options?.fetchImpl || fetch;
  try {
    const res = await doFetch(endpoint, {
      method: 'GET',
      headers: {
        'x-apikey': apiKey,
        Accept: 'application/json',
      },
      signal: AbortSignal.timeout(20000),
    });

    if (res.status === 401 || res.status === 403) {
      return {
        verdict: 'ERROR',
        malicious: 0,
        suspicious: 0,
        harmless: 0,
        undetected: 0,
        timeout: 0,
        failure: 0,
        totalEngines: 0,
        keyInvalid: true,
        httpStatus: res.status,
        error: `VirusTotal API key unauthorized (HTTP ${res.status}).`,
      };
    }

    if (res.status === 429) {
      const retryAfterHdr = Number(res.headers.get('retry-after') || 0);
      const errText = await res.text().catch(() => '');
      const isDaily =
        /daily|per\s*day|quota\s*exceeded|quotaexceedederror/i.test(errText) &&
        !/minute/i.test(errText);
      const retryAfterMs = isDaily
        ? Math.max(retryAfterHdr * 1000, computeNextUtcMidnightBufferMs())
        : Math.max(retryAfterHdr * 1000, 65_000);

      return {
        verdict: 'ERROR',
        malicious: 0,
        suspicious: 0,
        harmless: 0,
        undetected: 0,
        timeout: 0,
        failure: 0,
        totalEngines: 0,
        rateLimited: true,
        limitType: isDaily ? 'DAILY' : 'MINUTE',
        retryAfterMs,
        httpStatus: 429,
        error: isDaily
          ? 'VirusTotal daily quota reached (HTTP 429). Key cooling down until UTC reset.'
          : 'VirusTotal per-minute rate limit reached (HTTP 429). Key cooling down for ~65s.',
      };
    }

    if (res.status === 404) {
      return {
        verdict: 'UNDETECTED',
        malicious: 0,
        suspicious: 0,
        harmless: 0,
        undetected: 0,
        timeout: 0,
        failure: 0,
        totalEngines: 0,
        httpStatus: 404,
        vtReportUrl: buildVtGuiUrl(iocType, normalizedValue),
      };
    }

    if (!res.ok) {
      return {
        verdict: 'ERROR',
        malicious: 0,
        suspicious: 0,
        harmless: 0,
        undetected: 0,
        timeout: 0,
        failure: 0,
        totalEngines: 0,
        httpStatus: res.status,
        error: `VirusTotal HTTP ${res.status}`,
      };
    }

    const json = await res.json();
    const stats = json?.data?.attributes?.last_analysis_stats;
    return {
      ...parseVtStats(stats),
      httpStatus: 200,
      vtReportUrl: buildVtGuiUrl(iocType, normalizedValue),
      raw: json,
    };
  } catch (err: any) {
    return {
      verdict: 'ERROR',
      malicious: 0,
      suspicious: 0,
      harmless: 0,
      undetected: 0,
      timeout: 0,
      failure: 0,
      totalEngines: 0,
      error: err?.message || 'Network error querying VirusTotal',
    };
  }
}
