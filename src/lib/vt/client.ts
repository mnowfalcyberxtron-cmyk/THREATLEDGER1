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
  raw?: any;
  error?: string;
}

export interface VtKeyConfig {
  primaryConfigured: boolean;
  fallbackConfigured: boolean;
  totalKeysConfigured: number;
}

export function getVtKeyConfigStatus(): VtKeyConfig {
  return {
    primaryConfigured: Boolean(process.env.VT_API_KEY?.trim()),
    fallbackConfigured: Boolean(process.env.VT_API_FALLBACK_KEY?.trim()),
    totalKeysConfigured: getAuthorizedVtKeys().length,
  };
}

export function getAuthorizedVtKeys(): string[] {
  const envNames = [
    'VT_API_KEY',
    'VT_API_FALLBACK_KEY',
    'VT_API_KEY_3',
    'VT_API_KEY_4',
    'VT_API_KEY_5',
    'VT_API_KEY_6',
    'VT_API_KEY_7',
    'VT_API_KEY_8',
    'VT_API_KEY_9',
  ];
  const keys = new Set<string>();
  for (const name of envNames) {
    const val = process.env[name]?.trim();
    if (val) keys.add(val);
  }
  return Array.from(keys);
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

export function parseVtStats(stats: any): Omit<VtEngineRatings, 'raw' | 'error' | 'vtReportUrl' | 'rateLimited'> {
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

const keyLastUsedAt = new Map<string, number>();

async function waitForKeyRateLimit(apiKey: string, requestsPerMinutePerKey: number) {
  const rpm = Math.max(1, requestsPerMinutePerKey || 4);
  const minIntervalMs = Math.ceil(60000 / rpm);
  const last = keyLastUsedAt.get(apiKey) || 0;
  const elapsed = Date.now() - last;
  if (elapsed < minIntervalMs) {
    await new Promise((r) => setTimeout(r, minIntervalMs - elapsed));
  }
  keyLastUsedAt.set(apiKey, Date.now());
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

  await waitForKeyRateLimit(apiKey, options?.requestsPerMinutePerKey ?? 4);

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

    if (res.status === 429) {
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
        error: 'VirusTotal rate limit (HTTP 429) reached.',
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
        error: `VirusTotal HTTP ${res.status}`,
      };
    }

    const json = await res.json();
    const stats = json?.data?.attributes?.last_analysis_stats;
    return {
      ...parseVtStats(stats),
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
