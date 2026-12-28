import type { TabGroupColor } from './models';

const TRACKING_PARAMS = new Set([
  'ref',
  'ref_src',
  'ref_url',
  'fbclid',
  'gclid',
  'igshid',
  'mc_cid',
  'mc_eid',
  'spm',
  'from',
  'vd_source',
]);

export const GROUP_COLOR_PALETTE: readonly TabGroupColor[] = [
  'blue',
  'cyan',
  'green',
  'purple',
  'orange',
  'pink',
  'yellow',
  'red',
  'grey',
] as const;

export function normalizeUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return trimmed;
  }

  parsed.protocol = parsed.protocol.toLowerCase();
  parsed.hostname = parsed.hostname.toLowerCase();
  if (
    (parsed.protocol === 'http:' && parsed.port === '80') ||
    (parsed.protocol === 'https:' && parsed.port === '443')
  ) {
    parsed.port = '';
  }

  parsed.hash = '';

  const keptParams: Array<[string, string]> = [];
  parsed.searchParams.forEach((value, key) => {
    const lowerKey = key.toLowerCase();
    if (lowerKey.startsWith('utm_') || TRACKING_PARAMS.has(lowerKey)) {
      return;
    }
    keptParams.push([key, value]);
  });
  keptParams.sort(([aKey, aVal], [bKey, bVal]) => {
    if (aKey !== bKey) return aKey.localeCompare(bKey);
    return aVal.localeCompare(bVal);
  });

  const search = new URLSearchParams();
  for (const [key, value] of keptParams) {
    search.append(key, value);
  }
  const searchStr = search.toString();
  const pathname = parsed.pathname.replace(/\/+$/, '');
  const portSegment = parsed.port ? `:${parsed.port}` : '';
  return `${parsed.protocol}//${parsed.hostname}${portSegment}${pathname}${searchStr ? `?${searchStr}` : ''}`;
}

export function isIgnoredInternalUrl(url: string | undefined): boolean {
  if (!url) return true;
  const trimmed = url.trim().toLowerCase();
  if (!trimmed) return true;
  return (
    trimmed.startsWith('about:') ||
    trimmed.startsWith('chrome:') ||
    trimmed.startsWith('chrome-extension:') ||
    trimmed.startsWith('edge:') ||
    trimmed.startsWith('devtools:')
  );
}

export function isRedirectShortenerUrl(url: string | undefined): boolean {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return false;
    }
    const host = parsed.hostname.toLowerCase();
    return host === 't.co' || host === 'www.t.co';
  } catch {
    return false;
  }
}

export function detectSearchHub(rawUrl: string): {
  isSearchHub: boolean;
  query?: string;
} {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { isSearchHub: false };
  }

  const host = parsed.hostname.toLowerCase();
  const path = parsed.pathname;
  const params = parsed.searchParams;

  // Google / Bing / Kagi search pages
  if (
    ((/(^|\.)google\.[a-z.]+$/.test(host) ||
      /(^|\.)bing\.com$/.test(host) ||
      /(^|\.)kagi\.com$/.test(host)) &&
      path.startsWith('/search'))
  ) {
    const q = params.get('q')?.trim();
    return q ? { isSearchHub: true, query: q } : { isSearchHub: true };
  }

  // DuckDuckGo
  if (/(^|\.)duckduckgo\.com$/.test(host) && (path === '/' || path === '')) {
    const q = params.get('q')?.trim();
    if (q) return { isSearchHub: true, query: q };
  }

  // Perplexity
  if (/(^|\.)perplexity\.ai$/.test(host) && path.startsWith('/search')) {
    const q = params.get('q')?.trim();
    if (q) return { isSearchHub: true, query: q };
    const slug = path.slice('/search/'.length).trim();
    if (slug) {
      try {
        return { isSearchHub: true, query: decodeURIComponent(slug).replace(/-/g, ' ') };
      } catch {
        return { isSearchHub: true, query: slug };
      }
    }
    return { isSearchHub: true };
  }

  // Baidu
  if (/(^|\.)baidu\.com$/.test(host) && path.startsWith('/s')) {
    const q = (params.get('wd') ?? params.get('word'))?.trim();
    return q ? { isSearchHub: true, query: q } : { isSearchHub: true };
  }

  // MDN search
  if (host === 'developer.mozilla.org' && /\/search\/?$/.test(path)) {
    const q = params.get('q')?.trim();
    return q ? { isSearchHub: true, query: q } : { isSearchHub: true };
  }

  return { isSearchHub: false };
}

export function pickNextGroupColor(usedColors: TabGroupColor[]): TabGroupColor {
  const counts = new Map<TabGroupColor, number>();
  for (const color of GROUP_COLOR_PALETTE) {
    counts.set(color, 0);
  }
  for (const color of usedColors) {
    counts.set(color, (counts.get(color) ?? 0) + 1);
  }

  let bestColor: TabGroupColor = 'blue';
  let bestCount = Number.POSITIVE_INFINITY;
  for (const color of GROUP_COLOR_PALETTE) {
    const count = counts.get(color) ?? 0;
    if (count < bestCount) {
      bestCount = count;
      bestColor = color;
    }
  }
  return bestColor;
}

export function formatDwellMs(ms: number): string {
  if (!Number.isFinite(ms) || ms < 1000) {
    return '<1s';
  }
  const totalSeconds = Math.floor(ms / 1000);
  if (totalSeconds < 60) {
    return `${totalSeconds}s`;
  }
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return seconds > 0 ? `${minutes}m ${seconds}s` : `${minutes}m`;
}

export function deriveTrailTitle(
  pageTitle: string,
  fallbackTerm?: string
): string {
  const cleaned = pageTitle
    .replace(/\s*[-|–—·]\s*(Wikipedia|维基百科|MDN Web Docs|MDN|Medium|Substack|GitHub|YouTube|X|Twitter).*$/i, '')
    .trim();
  const base = fallbackTerm?.trim() || cleaned || pageTitle.trim() || '新思维链';
  return Array.from(base).slice(0, 18).join('');
}
