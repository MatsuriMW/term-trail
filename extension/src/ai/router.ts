import { buildTermCacheKey, getDb, type TermTrailDb } from '../shared/db';
import type {
  AiSettings,
  ExplanationDepth,
  ModelSlotConfig,
  TermEngine,
  TermLookupResult,
  TermSource,
} from '../shared/models';
import { deriveTrailTitle } from '../shared/url-utils';
import {
  defaultBaseUrlForProvider,
  hasOriginPermission,
} from './origin-permissions';
import {
  DISAMBIGUATE_RESPONSE_SCHEMA,
  buildDisambiguateQueryPrompt,
  buildProgressiveTermPrompt,
} from './prompts';
import { streamAnthropicMessages } from './providers/anthropic';
import {
  checkNanoAvailability,
  tryDirectNanoPrompt,
  type NanoPromptResult,
} from './providers/builtin-nano';
import { streamGeminiGenerate } from './providers/gemini-api';
import {
  streamOpenAiCompatibleChat,
  type ProviderStreamResult,
} from './providers/openai-compatible';
import { hashText, resolveTermFromWikiMdn } from './providers/wiki-mdn';
import { readAiSettings } from './settings-store';

const CACHE_TTL_MS = 7 * 86_400_000;
const DISAMBIGUATE_TIMEOUT_MS = 1500;

export interface RouterDeps {
  db?: TermTrailDb;
  settings?: AiSettings;
  fetchImpl?: typeof fetch;
  hasPermission?: (baseUrl: string) => Promise<boolean>;
  invokeWindowNano?: (params: {
    systemPrompt: string;
    userPrompt: string;
    responseConstraint?: Record<string, unknown>;
    onChunk?: (delta: string) => void;
    signal?: AbortSignal;
  }) => Promise<NanoPromptResult | null>;
  now?: () => number;
}

function currentMonthKey(timestamp: number): string {
  const d = new Date(timestamp);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

async function recordMasteryAndUsage(
  db: TermTrailDb,
  term: string,
  nowMs: number,
  options: { cacheHit: boolean; inputTokens?: number; outputTokens?: number }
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
    requests: (existingStats?.requests ?? 0) + (options.cacheHit ? 0 : 1),
    inputTokens:
      (existingStats?.inputTokens ?? 0) + (options.inputTokens ?? 0),
    outputTokens:
      (existingStats?.outputTokens ?? 0) + (options.outputTokens ?? 0),
    cacheHits: (existingStats?.cacheHits ?? 0) + (options.cacheHit ? 1 : 0),
  });
}

function resolveEffectiveBaseUrl(slot: ModelSlotConfig): string | undefined {
  return slot.baseUrl?.trim() || defaultBaseUrlForProvider(slot.provider);
}

async function runByokSlot(
  slot: ModelSlotConfig,
  prompt: { systemPrompt: string; userPrompt: string },
  options: {
    maxTokens?: number;
    onChunk?: (delta: string) => void;
    signal?: AbortSignal;
    fetchImpl?: typeof fetch;
    hasPermission: (baseUrl: string) => Promise<boolean>;
  }
): Promise<ProviderStreamResult> {
  const baseUrl = resolveEffectiveBaseUrl(slot);
  if (!baseUrl) {
    throw new Error(`Provider ${slot.provider} 缺少 Base URL`);
  }

  const permitted = await options.hasPermission(baseUrl);
  if (!permitted) {
    throw new Error(`尚未授权域名 ${new URL(baseUrl).origin}`);
  }

  if (slot.provider !== 'ollama' && !slot.apiKey?.trim()) {
    throw new Error(`Provider ${slot.provider} 未配置 API Key`);
  }

  if (slot.provider === 'anthropic') {
    return streamAnthropicMessages({
      baseUrl,
      model: slot.model,
      apiKey: slot.apiKey!.trim(),
      systemPrompt: prompt.systemPrompt,
      userPrompt: prompt.userPrompt,
      maxTokens: options.maxTokens ?? slot.maxTokens ?? 260,
      onChunk: options.onChunk,
      signal: options.signal,
      fetchImpl: options.fetchImpl,
    });
  }

  if (slot.provider === 'gemini') {
    return streamGeminiGenerate({
      baseUrl,
      model: slot.model,
      apiKey: slot.apiKey!.trim(),
      systemPrompt: prompt.systemPrompt,
      userPrompt: prompt.userPrompt,
      maxTokens: options.maxTokens ?? slot.maxTokens ?? 260,
      onChunk: options.onChunk,
      signal: options.signal,
      fetchImpl: options.fetchImpl,
    });
  }

  // openai_compatible & ollama share the OpenAI chat/completions wire format.
  return streamOpenAiCompatibleChat({
    baseUrl,
    model: slot.model,
    apiKey: slot.apiKey,
    systemPrompt: prompt.systemPrompt,
    userPrompt: prompt.userPrompt,
    maxTokens: options.maxTokens ?? slot.maxTokens ?? 260,
    onChunk: options.onChunk,
    signal: options.signal,
    fetchImpl: options.fetchImpl,
  });
}

function throwIfAborted(signal?: AbortSignal): void {
  if (!signal?.aborted) return;
  throw signal.reason ?? new DOMException('Aborted', 'AbortError');
}

export async function resolveTermWithRouter(
  params: {
    term: string;
    contextSnippet: string;
    trailContextTerms?: string[];
    explanationDepth?: ExplanationDepth;
    url: string;
    onChunk?: (delta: string) => void;
    signal?: AbortSignal;
  },
  deps: RouterDeps = {}
): Promise<TermLookupResult> {
  const term = params.term.trim();
  const db = deps.db ?? getDb();
  const settings = deps.settings ?? (await readAiSettings());
  const nowMs = (deps.now ?? Date.now)();
  const hasPermission = deps.hasPermission ?? hasOriginPermission;
  const depth: ExplanationDepth =
    params.explanationDepth ?? settings.explanationDepth;

  const trailTerms = (params.trailContextTerms ?? [])
    .map((t) => t.trim())
    .filter(Boolean)
    .slice(0, 5);

  const builtPrompt = buildProgressiveTermPrompt({
    term,
    contextSnippet: params.contextSnippet,
    trailContextTerms: trailTerms,
    depth,
  });
  const promptPreview = settings.showPromptPreview
    ? builtPrompt.preview
    : undefined;

  const contextHash = hashText(params.contextSnippet);
  const trailContextHash =
    trailTerms.length > 0 ? hashText(trailTerms.join('|')) : 'none';
  const cacheKey = buildTermCacheKey({
    term,
    contextHash,
    trailContextHash,
    depth,
  });

  // 1. Check 7-day Dexie cache first (0 external requests on hit).
  const cached = await db.termCache.get(cacheKey);
  if (cached && cached.expiresAt > nowMs) {
    await recordMasteryAndUsage(db, term, nowMs, { cacheHit: true });
    if (cached.explanation) {
      params.onChunk?.(cached.explanation);
    }
    return {
      term,
      explanation: cached.explanation,
      engine: cached.engine,
      sources: cached.sources ?? [],
      primaryRefUrl: cached.sources?.[0]?.url,
      cached: true,
      promptPreview,
    };
  }

  const slot = settings.fastSlot;
  let fallbackReason: string | undefined;
  let streamedAny = false;
  const emitChunk = (delta: string): void => {
    streamedAny = true;
    params.onChunk?.(delta);
  };

  // 2. Try Built-in Gemini Nano when configured (Side Panel window bridge first).
  if (slot.provider === 'builtin_nano') {
    let nanoResult: NanoPromptResult | null = null;
    if (deps.invokeWindowNano) {
      try {
        nanoResult = await deps.invokeWindowNano({
          systemPrompt: builtPrompt.systemPrompt,
          userPrompt: builtPrompt.userPrompt,
          onChunk: emitChunk,
          signal: params.signal,
        });
      } catch (err) {
        if (params.signal?.aborted) {
          throw err;
        }
        nanoResult = null;
      }
      throwIfAborted(params.signal);
    }
    if (!nanoResult && !streamedAny) {
      nanoResult = await tryDirectNanoPrompt({
        systemPrompt: builtPrompt.systemPrompt,
        userPrompt: builtPrompt.userPrompt,
        onChunk: emitChunk,
        signal: params.signal,
      });
      throwIfAborted(params.signal);
    }

    if (nanoResult?.fullText) {
      const result: TermLookupResult = {
        term,
        explanation: nanoResult.fullText,
        engine: 'gemini_nano',
        sources: [],
        cached: false,
        promptPreview,
      };
      await db.termCache.put({
        cacheKey,
        term: term.toLowerCase(),
        contextHash,
        trailContextHash,
        depth,
        explanation: result.explanation,
        engine: 'gemini_nano',
        sources: [],
        createdAt: nowMs,
        expiresAt: nowMs + CACHE_TTL_MS,
      });
      await recordMasteryAndUsage(db, term, nowMs, {
        cacheHit: false,
        inputTokens: nanoResult.usage?.inputTokens ?? 0,
        outputTokens: nanoResult.usage?.outputTokens ?? 0,
      });
      return result;
    }

    fallbackReason = '端侧 Gemini Nano 暂不可用，已回退 Wiki/MDN';
  }

  // 3. Try BYOK provider inside Service Worker (API key never leaves SW).
  if (
    slot.provider === 'openai_compatible' ||
    slot.provider === 'anthropic' ||
    slot.provider === 'gemini' ||
    slot.provider === 'ollama'
  ) {
    try {
      const byokResult = await runByokSlot(slot, builtPrompt, {
        onChunk: emitChunk,
        signal: params.signal,
        fetchImpl: deps.fetchImpl,
        hasPermission,
      });
      if (byokResult.fullText) {
        const engine: TermEngine = 'byok';
        await db.termCache.put({
          cacheKey,
          term: term.toLowerCase(),
          contextHash,
          trailContextHash,
          depth,
          explanation: byokResult.fullText,
          engine,
          sources: [],
          createdAt: nowMs,
          expiresAt: nowMs + CACHE_TTL_MS,
        });
        await recordMasteryAndUsage(db, term, nowMs, {
          cacheHit: false,
          inputTokens: byokResult.usage.inputTokens,
          outputTokens: byokResult.usage.outputTokens,
        });
        return {
          term,
          explanation: byokResult.fullText,
          engine,
          sources: [],
          cached: false,
          promptPreview,
        };
      }
      fallbackReason = '模型返回空内容，已回退 Wiki/MDN';
    } catch (err) {
      if (params.signal?.aborted) {
        throw err;
      }
      const msg = err instanceof Error ? err.message : String(err);
      fallbackReason = `${msg}，已回退 Wiki/MDN`;
    }
  }

  // 4. Fallback to zero-key Wikipedia / MDN summary API.
  throwIfAborted(params.signal);
  const wikiResult = await resolveTermFromWikiMdn(
    {
      term,
      contextSnippet: params.contextSnippet,
      url: params.url,
      depth,
    },
    { db, fetchImpl: deps.fetchImpl, now: () => nowMs }
  );

  // Mirror successful fallback into the trail-context cache key so repeats stay local.
  if (wikiResult.sources.length > 0 && trailContextHash !== 'none') {
    await db.termCache.put({
      cacheKey,
      term: term.toLowerCase(),
      contextHash,
      trailContextHash,
      depth,
      explanation: wikiResult.explanation,
      engine: 'wiki_mdn',
      sources: wikiResult.sources,
      createdAt: nowMs,
      expiresAt: nowMs + CACHE_TTL_MS,
    });
  }

  if (wikiResult.explanation && !streamedAny) {
    params.onChunk?.(wikiResult.explanation);
  }

  return {
    ...wikiResult,
    promptPreview,
    fallbackReason,
  };
}

function parseDisambiguationJson(rawText: string): {
  searchQuery?: string;
  groupTitle?: string;
} {
  const cleaned = rawText
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  const parsed = JSON.parse(cleaned) as {
    searchQuery?: unknown;
    groupTitle?: unknown;
  };
  return {
    searchQuery:
      typeof parsed.searchQuery === 'string' && parsed.searchQuery.trim()
        ? parsed.searchQuery.trim()
        : undefined,
    groupTitle:
      typeof parsed.groupTitle === 'string' && parsed.groupTitle.trim()
        ? Array.from(parsed.groupTitle.trim()).slice(0, 18).join('')
        : undefined,
  };
}

export async function disambiguateSearchQuery(
  params: {
    term: string;
    contextSnippet: string;
    sourceTitle: string;
  },
  deps: RouterDeps = {}
): Promise<{
  searchQuery: string;
  groupTitle: string;
  disambiguated: boolean;
}> {
  const fallback = {
    searchQuery: params.term.trim(),
    groupTitle: deriveTrailTitle(params.sourceTitle, params.term),
    disambiguated: false,
  };

  const settings = deps.settings ?? (await readAiSettings());
  const slot = settings.fastSlot;
  if (slot.provider === 'wiki_mdn') {
    return fallback;
  }

  const prompt = buildDisambiguateQueryPrompt({
    term: params.term,
    contextSnippet: params.contextSnippet,
  });

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), DISAMBIGUATE_TIMEOUT_MS);

  try {
    let rawText = '';
    if (slot.provider === 'builtin_nano') {
      const nanoRes = deps.invokeWindowNano
        ? await deps.invokeWindowNano({
            systemPrompt: prompt.systemPrompt,
            userPrompt: prompt.userPrompt,
            responseConstraint: DISAMBIGUATE_RESPONSE_SCHEMA,
            signal: controller.signal,
          })
        : await tryDirectNanoPrompt({
            systemPrompt: prompt.systemPrompt,
            userPrompt: prompt.userPrompt,
            responseConstraint: DISAMBIGUATE_RESPONSE_SCHEMA,
            signal: controller.signal,
          });
      rawText = nanoRes?.fullText ?? '';
    } else {
      const byokRes = await runByokSlot(slot, prompt, {
        maxTokens: 96,
        signal: controller.signal,
        fetchImpl: deps.fetchImpl,
        hasPermission: deps.hasPermission ?? hasOriginPermission,
      });
      rawText = byokRes.fullText;
    }

    if (!rawText) return fallback;
    const parsed = parseDisambiguationJson(rawText);
    return {
      searchQuery: parsed.searchQuery ?? fallback.searchQuery,
      groupTitle: parsed.groupTitle ?? fallback.groupTitle,
      disambiguated: Boolean(parsed.searchQuery || parsed.groupTitle),
    };
  } catch {
    return fallback;
  } finally {
    clearTimeout(timer);
  }
}

export async function testModelSlotConnection(
  slot: ModelSlotConfig,
  deps: Pick<RouterDeps, 'fetchImpl' | 'hasPermission' | 'now'> = {}
): Promise<{ ok: boolean; latencyMs: number; detail: string }> {
  const nowFn = deps.now ?? Date.now;
  const started = nowFn();

  if (slot.provider === 'wiki_mdn') {
    return {
      ok: true,
      latencyMs: nowFn() - started,
      detail: 'Wikipedia / MDN 免费只读接口已静态授权，无需 API Key。',
    };
  }

  if (slot.provider === 'builtin_nano') {
    const state = await checkNanoAvailability(2500);
    return {
      ok: state === 'available',
      latencyMs: nowFn() - started,
      detail:
        state === 'available'
          ? '端侧 Gemini Nano 已就绪。'
          : `当前状态：${state}（若为 downloadable，请在侧栏或设置页点击下载）`,
    };
  }

  try {
    const res = await runByokSlot(
      slot,
      {
        systemPrompt: '只回复 OK 两个字母。',
        userPrompt: 'ping',
      },
      {
        maxTokens: 16,
        fetchImpl: deps.fetchImpl,
        hasPermission: deps.hasPermission ?? hasOriginPermission,
      }
    );
    return {
      ok: true,
      latencyMs: nowFn() - started,
      detail: res.fullText
        ? `连接成功（响应：${res.fullText.slice(0, 24)}）`
        : '连接成功（接口返回 200）',
    };
  } catch (err) {
    return {
      ok: false,
      latencyMs: nowFn() - started,
      detail: err instanceof Error ? err.message : String(err),
    };
  }
}
