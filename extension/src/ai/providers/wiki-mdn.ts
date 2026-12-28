import { buildTermCacheKey, getDb, type TermTrailDb } from '../../shared/db';
import type {
  ExplanationDepth,
  TermLookupResult,
  TermSource,
} from '../../shared/models';

const CACHE_TTL_MS = 7 * 86_400_000;
const MAX_EXPLANATION_CHARS = 260;

const CJK_PATTERN = /[\u4e00-\u9fff]/;
const MDN_HINT_PATTERN =
  /(\.|::|^(CSS|DOM|HTML|HTTP|API|WebGPU|IndexedDB|Shadow|Highlight|Range|Fetch|Worker|Storage)|API$|Highlight|Worker|Storage|Observer|Shadow DOM)/i;
const CAMEL_CASE_PATTERN = /[a-z][A-Z]/;

export interface WikiMdnDeps {
  db?: TermTrailDb;
  fetchImpl?: typeof fetch;
  now?: () => number;
}

export function hashText(input: string): string {
  const normalized = input.trim().replace(/\s+/g, ' ').slice(0, 200);
  let hash = 0x811c9dc5;
  for (let i = 0; i < normalized.length; i++) {
    hash ^= normalized.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

function currentMonthKey(timestamp: number): string {
  const d = new Date(timestamp);
  const year = d.getUTCFullYear();
  const month = String(d.getUTCMonth() + 1).padStart(2, '0');
  return `${year}-${month}`;
}

function trimToSentences(rawText: string, maxChars = MAX_EXPLANATION_CHARS): string {
  const cleaned = rawText.replace(/\s+/g, ' ').trim();
  if (!cleaned) return '';

  const sentences = cleaned.match(/[^。！？.!?]+[。！？.!?]?/g) ?? [cleaned];
  const picked: string[] = [];
  let total = 0;
  for (const sentence of sentences) {
    const s = sentence.trim();
    if (!s) continue;
    if (picked.length >= 2) break;
    if (picked.length > 0 && total + s.length > maxChars) break;
    picked.push(s);
    total += s.length;
  }

  const joined = picked.join(CJK_PATTERN.test(cleaned) ? '' : ' ').trim();
  if (joined.length <= maxChars) return joined;
  return `${joined.slice(0, maxChars - 1).trim()}…`;
}

function dedupeSources(sources: TermSource[], max = 3): TermSource[] {
  const seenUrls = new Set<string>();
  const seenLabels = new Set<string>();
  const result: TermSource[] = [];
  for (const src of sources) {
    const labelKey = src.label.trim().toLowerCase();
    if (!src.url || seenUrls.has(src.url) || seenLabels.has(labelKey)) continue;
    seenUrls.add(src.url);
    seenLabels.add(labelKey);
    result.push(src);
    if (result.length >= max) break;
  }
  return result;
}

function shouldPreferMdn(term: string, pageUrl: string): boolean {
  try {
    if (new URL(pageUrl).hostname.toLowerCase() === 'developer.mozilla.org') {
      return true;
    }
  } catch {
    // ignore invalid URL
  }
  return MDN_HINT_PATTERN.test(term) || CAMEL_CASE_PATTERN.test(term);
}

interface MdnSearchResponse {
  documents?: Array<{
    title?: string;
    mdn_url?: string;
    summary?: string;
  }>;
}

interface WikiSummaryResponse {
  title?: string;
  extract?: string;
  type?: string;
  content_urls?: {
    desktop?: { page?: string };
  };
}

async function queryMdn(
  term: string,
  locale: 'en-US' | 'zh-CN',
  fetchImpl: typeof fetch
): Promise<{ explanation: string; sources: TermSource[]; primaryRefUrl: string } | null> {
  const endpoint = `https://developer.mozilla.org/api/v1/search?q=${encodeURIComponent(term)}&locale=${locale}&size=3`;
  try {
    const resp = await fetchImpl(endpoint, {
      headers: { Accept: 'application/json' },
    });
    if (!resp.ok) return null;
    const data = (await resp.json()) as MdnSearchResponse;
    const docs = data.documents?.filter((d) => d.mdn_url && d.title) ?? [];
    const first = docs[0];
    if (!first || !first.mdn_url) return null;

    const explanation = trimToSentences(first.summary ?? '');
    if (!explanation) return null;

    const sources = dedupeSources(
      docs.map((doc) => ({
        label: doc.title ? `MDN: ${doc.title}` : 'MDN Web Docs',
        url: `https://developer.mozilla.org${doc.mdn_url}`,
      }))
    );
    return {
      explanation,
      sources,
      primaryRefUrl: `https://developer.mozilla.org${first.mdn_url}`,
    };
  } catch {
    return null;
  }
}

async function fetchWikiSummary(
  lang: 'zh' | 'en',
  title: string,
  fetchImpl: typeof fetch
): Promise<WikiSummaryResponse | null> {
  const slug = encodeURIComponent(title.trim().replace(/\s+/g, '_'));
  const endpoint = `https://${lang}.wikipedia.org/api/rest_v1/page/summary/${slug}`;
  try {
    const resp = await fetchImpl(endpoint, {
      headers: { Accept: 'application/json' },
    });
    if (!resp.ok) return null;
    const data = (await resp.json()) as WikiSummaryResponse;
    if (!data.extract || data.type === 'disambiguation') {
      return null;
    }
    return data;
  } catch {
    return null;
  }
}

async function searchWikiTitle(
  lang: 'zh' | 'en',
  term: string,
  fetchImpl: typeof fetch
): Promise<string[]> {
  const endpoint = `https://${lang}.wikipedia.org/w/api.php?action=opensearch&search=${encodeURIComponent(term)}&limit=3&format=json`;
  try {
    const resp = await fetchImpl(endpoint, {
      headers: { Accept: 'application/json' },
    });
    if (!resp.ok) return [];
    const data = (await resp.json()) as [string, string[], string[], string[]];
    return Array.isArray(data?.[1]) ? data[1].filter(Boolean) : [];
  } catch {
    return [];
  }
}

async function queryWikipedia(
  term: string,
  lang: 'zh' | 'en',
  fetchImpl: typeof fetch
): Promise<{ explanation: string; sources: TermSource[]; primaryRefUrl: string } | null> {
  let summary = await fetchWikiSummary(lang, term, fetchImpl);
  let opensearchTitles: string[] = [];

  if (!summary) {
    opensearchTitles = await searchWikiTitle(lang, term, fetchImpl);
    if (opensearchTitles[0]) {
      summary = await fetchWikiSummary(lang, opensearchTitles[0], fetchImpl);
    }
  }

  if (!summary || !summary.extract) return null;

  const explanation = trimToSentences(summary.extract);
  if (!explanation) return null;

  const pageTitle = summary.title ?? opensearchTitles[0] ?? term;
  const pageUrl =
    summary.content_urls?.desktop?.page ??
    `https://${lang}.wikipedia.org/wiki/${encodeURIComponent(pageTitle.replace(/\s+/g, '_'))}`;

  const sources: TermSource[] = [
    {
      label: lang === 'zh' ? `维基百科: ${pageTitle}` : `Wikipedia: ${pageTitle}`,
      url: pageUrl,
    },
  ];
  for (const altTitle of opensearchTitles.slice(1)) {
    sources.push({
      label: lang === 'zh' ? `维基百科: ${altTitle}` : `Wikipedia: ${altTitle}`,
      url: `https://${lang}.wikipedia.org/wiki/${encodeURIComponent(altTitle.replace(/\s+/g, '_'))}`,
    });
  }

  return {
    explanation,
    sources: dedupeSources(sources),
    primaryRefUrl: pageUrl,
  };
}

async function recordMasteryAndUsage(
  db: TermTrailDb,
  term: string,
  nowMs: number,
  cacheHit: boolean
): Promise<void> {
  const normalizedTerm = term.trim().toLowerCase();
  const existingMastery = await db.termMastery.get(normalizedTerm);
  if (existingMastery) {
    await db.termMastery.put({
      ...existingMastery,
      lookupCount: existingMastery.lookupCount + 1,
      lastLookedUpAt: nowMs,
    });
  } else {
    await db.termMastery.put({
      term: term.trim(),
      normalizedTerm,
      lookupCount: 1,
      status: 'learning',
      lastLookedUpAt: nowMs,
    });
  }

  const monthKey = currentMonthKey(nowMs);
  const existingStats = await db.usageStats.get(monthKey);
  await db.usageStats.put({
    monthKey,
    requests: (existingStats?.requests ?? 0) + (cacheHit ? 0 : 1),
    inputTokens: existingStats?.inputTokens ?? 0,
    outputTokens: existingStats?.outputTokens ?? 0,
    cacheHits: (existingStats?.cacheHits ?? 0) + (cacheHit ? 1 : 0),
  });
}

export async function resolveTermFromWikiMdn(
  params: {
    term: string;
    contextSnippet: string;
    url: string;
    depth?: ExplanationDepth;
  },
  deps: WikiMdnDeps = {}
): Promise<TermLookupResult> {
  const term = params.term.trim();
  const depth: ExplanationDepth = params.depth ?? 'plain';
  const db = deps.db ?? getDb();
  const fetchImpl = deps.fetchImpl ?? fetch;
  const nowMs = (deps.now ?? Date.now)();

  const contextHash = hashText(params.contextSnippet);
  const cacheKey = buildTermCacheKey({
    term,
    contextHash,
    trailContextHash: 'none',
    depth,
  });

  const cached = await db.termCache.get(cacheKey);
  if (cached && cached.expiresAt > nowMs) {
    await recordMasteryAndUsage(db, term, nowMs, true);
    return {
      term,
      explanation: cached.explanation,
      engine: cached.engine,
      sources: cached.sources ?? [],
      primaryRefUrl: cached.sources?.[0]?.url,
      cached: true,
    };
  }

  const hasCjk = CJK_PATTERN.test(term);
  const preferMdn = shouldPreferMdn(term, params.url);

  let resolved: {
    explanation: string;
    sources: TermSource[];
    primaryRefUrl: string;
  } | null = null;

  if (preferMdn) {
    resolved = await queryMdn(term, 'en-US', fetchImpl);
    if (!resolved && hasCjk) {
      resolved = await queryMdn(term, 'zh-CN', fetchImpl);
    }
    if (!resolved) {
      resolved = await queryWikipedia(term, hasCjk ? 'zh' : 'en', fetchImpl);
    }
  } else if (hasCjk) {
    resolved = await queryWikipedia(term, 'zh', fetchImpl);
    if (!resolved) {
      resolved = await queryWikipedia(term, 'en', fetchImpl);
    }
    if (!resolved) {
      resolved = await queryMdn(term, 'zh-CN', fetchImpl);
    }
  } else {
    resolved = await queryWikipedia(term, 'en', fetchImpl);
    if (!resolved) {
      resolved = await queryMdn(term, 'en-US', fetchImpl);
    }
  }

  if (!resolved) {
    // Do not persist miss fallbacks into the 7-day termCache.
    await recordMasteryAndUsage(db, term, nowMs, false);
    return {
      term,
      explanation: `Wikipedia / MDN 暂未收录「${term}」的直接词条，可点击下方「组内搜索深挖」用默认搜索引擎进一步查阅。`,
      engine: 'wiki_mdn',
      sources: [],
      cached: false,
    };
  }

  await db.termCache.put({
    cacheKey,
    term: term.toLowerCase(),
    contextHash,
    trailContextHash: 'none',
    depth,
    explanation: resolved.explanation,
    engine: 'wiki_mdn',
    sources: resolved.sources,
    createdAt: nowMs,
    expiresAt: nowMs + CACHE_TTL_MS,
  });
  await recordMasteryAndUsage(db, term, nowMs, false);

  return {
    term,
    explanation: resolved.explanation,
    engine: 'wiki_mdn',
    sources: resolved.sources,
    primaryRefUrl: resolved.primaryRefUrl,
    cached: false,
  };
}
