import { buildTermCacheKey, getDb, type TermTrailDb } from '../shared/db';
import type {
  AiSettings,
  ExplanationDepth,
  ModelSlotConfig,
  TermEngine,
  TermLookupResult,
  TermSource,
  ThoughtTrail,
  TrailChatTurn,
  TrailEdge,
  TrailNode,
} from '../shared/models';
import { deriveTrailTitle } from '../shared/url-utils';
import {
  defaultBaseUrlForProvider,
  hasOriginPermission,
} from './origin-permissions';
import {
  DISAMBIGUATE_RESPONSE_SCHEMA,
  buildAskTrailPrompt,
  buildDisambiguateQueryPrompt,
  buildProgressiveTermPrompt,
  buildTrailSummaryPrompt,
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
  invokeWindowSummarizer?: (params: {
    text: string;
    context?: string;
    signal?: AbortSignal;
  }) => Promise<string | null>;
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

function isByokProvider(provider: ModelSlotConfig['provider']): boolean {
  return (
    provider === 'openai_compatible' ||
    provider === 'anthropic' ||
    provider === 'gemini' ||
    provider === 'ollama'
  );
}

function collectObsidianLinksAndDrafts(
  nodes: TrailNode[],
  edges: TrailEdge[]
): string {
  const conceptSet = new Set<string>();
  const cardLines: string[] = [];

  for (const node of nodes) {
    for (const lk of node.lookups) {
      const term = lk.term.trim();
      if (term) conceptSet.add(term);
      if (cardLines.length < 4 && term && lk.explanation) {
        cardLines.push(`- 问：在「${node.title}」语境下，${term} 是什么？\n  答：${lk.explanation}`);
      }
    }
  }
  for (const edge of edges) {
    if (edge.term?.trim() && conceptSet.size < 10) {
      conceptSet.add(edge.term.trim());
    }
  }

  const links = [...conceptSet]
    .slice(0, 10)
    .map((term) => `[[${term}]]`)
    .join(' · ');

  const lines: string[] = [];
  if (links) {
    lines.push(`相关双链：${links}`);
  } else {
    lines.push('相关双链：暂无术语注脚，可在网页点选术语补充。');
  }
  if (cardLines.length > 0) {
    lines.push('', ...cardLines);
  }
  return lines.join('\n');
}

function buildOfflineConvergenceReport(
  trail: ThoughtTrail,
  nodes: TrailNode[],
  edges: TrailEdge[],
  summarizerPoints?: string | null
): string {
  const nodeById = new Map(nodes.map((n) => [n.id, n]));
  const rootNode = nodeById.get(trail.rootNodeId) ?? nodes[0];
  const outCounts = new Map<string, number>();
  for (const edge of edges) {
    outCounts.set(edge.fromNodeId, (outCounts.get(edge.fromNodeId) ?? 0) + 1);
  }

  const summaryLines: string[] = [];
  if (summarizerPoints) {
    summaryLines.push(summarizerPoints.trim());
  } else if (rootNode) {
    const exploredCount = nodes.filter((n) => !n.isSearchHub).length;
    const totalLookups = nodes.reduce((sum, n) => sum + n.lookups.length, 0);
    const totalTakeaways = nodes.reduce((sum, n) => sum + n.keyTakeaways.length, 0);
    summaryLines.push(
      `- 起点为「${rootNode.title}」，共沉淀 ${exploredCount} 个内容节点、${totalLookups} 条术语注脚与 ${totalTakeaways} 条收获。`
    );
    const pathPreviews = edges.slice(0, 5).map((edge) => {
      const from = nodeById.get(edge.fromNodeId)?.title ?? '起点';
      const to = nodeById.get(edge.toNodeId)?.title ?? '目标';
      const label = edge.term || edge.searchQuery || edge.trigger;
      return `「${from}」经「${label}」延伸至「${to}」`;
    });
    if (pathPreviews.length > 0) {
      summaryLines.push(`- 主要推进脉络：${pathPreviews.join('；')}。`);
    }
    const takeaways = nodes.flatMap((n) =>
      n.keyTakeaways.map((tk) => `- [${n.title}] ${tk}`)
    );
    if (takeaways.length > 0) {
      summaryLines.push(...takeaways.slice(0, 4));
    }
  } else {
    summaryLines.push('- 当前思维链尚无节点。');
  }

  const unresolvedLines: string[] = [];
  const leafWithoutNotes = nodes.filter(
    (n) =>
      n.id !== trail.rootNodeId &&
      !n.isSearchHub &&
      (outCounts.get(n.id) ?? 0) === 0 &&
      n.lookups.length === 0 &&
      n.keyTakeaways.length === 0
  );
  if (leafWithoutNotes.length > 0) {
    unresolvedLines.push(
      `- 以下叶节点尚未留下注脚或收获，建议复查是否仍有悬念：${leafWithoutNotes
        .slice(0, 4)
        .map((n) => `「${n.title}」`)
        .join('、')}。`
    );
  }
  const hubOnly = nodes.filter(
    (n) => n.isSearchHub && (outCounts.get(n.id) ?? 0) === 0
  );
  if (hubOnly.length > 0) {
    unresolvedLines.push(
      `- 有 ${hubOnly.length} 个搜索中转页尚未点开结果页验证。`
    );
  }
  const conflictCandidates = nodes
    .flatMap((n) => n.keyTakeaways.map((tk) => ({ title: n.title, tk })))
    .filter((item) => /(但是|然而|冲突|矛盾|相反|待确认|存疑|疑问|\?|？)/.test(item.tk));
  for (const item of conflictCandidates.slice(0, 3)) {
    unresolvedLines.push(`- [${item.title}] 潜在冲突/疑问：${item.tk}`);
  }
  if (unresolvedLines.length === 0) {
    unresolvedLines.push('- 暂未检测到明显未解分支或显式冲突，可补充个人收获用于交叉检验。');
  }

  return [
    '## 因果与思路收敛',
    summaryLines.join('\n'),
    '',
    '## 未解悬念与观点冲突',
    unresolvedLines.join('\n'),
    '',
    '## Obsidian 双链与复习卡草稿',
    collectObsidianLinksAndDrafts(nodes, edges),
  ].join('\n');
}

function recordDeepUsage(
  db: TermTrailDb,
  nowMs: number,
  usage: { inputTokens: number; outputTokens: number }
): Promise<void> {
  const monthKey = currentMonthKey(nowMs);
  return db.usageStats.get(monthKey).then(async (existingStats) => {
    await db.usageStats.put({
      monthKey,
      requests: (existingStats?.requests ?? 0) + 1,
      inputTokens: (existingStats?.inputTokens ?? 0) + usage.inputTokens,
      outputTokens: (existingStats?.outputTokens ?? 0) + usage.outputTokens,
      cacheHits: existingStats?.cacheHits ?? 0,
    });
  });
}

export interface DeepTextResult {
  fullText: string;
  engine: TermEngine;
  fallbackReason?: string;
}

export async function generateTrailConvergenceReport(
  params: {
    trail: ThoughtTrail;
    nodes: TrailNode[];
    edges: TrailEdge[];
    onChunk?: (delta: string) => void;
    signal?: AbortSignal;
  },
  deps: RouterDeps = {}
): Promise<DeepTextResult> {
  const db = deps.db ?? getDb();
  const settings = deps.settings ?? (await readAiSettings());
  const nowMs = (deps.now ?? Date.now)();
  const hasPermission = deps.hasPermission ?? hasOriginPermission;
  const slot = settings.deepSlot;
  const prompt = buildTrailSummaryPrompt({
    trail: params.trail,
    nodes: params.nodes,
    edges: params.edges,
  });

  let fallbackReason: string | undefined;
  let streamedAny = false;
  const emit = (delta: string): void => {
    streamedAny = true;
    params.onChunk?.(delta);
  };

  if (isByokProvider(slot.provider)) {
    try {
      const res = await runByokSlot(slot, prompt, {
        maxTokens: slot.maxTokens ?? 900,
        onChunk: emit,
        signal: params.signal,
        fetchImpl: deps.fetchImpl,
        hasPermission,
      });
      if (res.fullText) {
        await recordDeepUsage(db, nowMs, res.usage);
        return { fullText: res.fullText, engine: 'byok' };
      }
      fallbackReason = 'Deep 模型返回空内容，已回退本地收敛';
    } catch (err) {
      if (params.signal?.aborted) throw err;
      fallbackReason = `${err instanceof Error ? err.message : String(err)}，已回退本地收敛`;
    }
  }

  if (slot.provider === 'builtin_nano' || fallbackReason) {
    if (deps.invokeWindowNano && !streamedAny) {
      const nanoRes = await deps
        .invokeWindowNano({
          systemPrompt: prompt.systemPrompt,
          userPrompt: prompt.userPrompt,
          onChunk: emit,
          signal: params.signal,
        })
        .catch(() => null);
      throwIfAborted(params.signal);
      if (nanoRes?.fullText) {
        return {
          fullText: nanoRes.fullText,
          engine: 'gemini_nano',
          fallbackReason,
        };
      }
    }

    if (deps.invokeWindowSummarizer && !streamedAny) {
      const summarized = await deps
        .invokeWindowSummarizer({
          text: prompt.userPrompt,
          context: `思维链「${params.trail.title}」的跨网页收敛总结`,
          signal: params.signal,
        })
        .catch(() => null);
      throwIfAborted(params.signal);
      if (summarized) {
        const composed = buildOfflineConvergenceReport(
          params.trail,
          params.nodes,
          params.edges,
          summarized
        );
        emit(composed);
        return {
          fullText: composed,
          engine: 'gemini_nano',
          fallbackReason: fallbackReason ?? '使用 Chrome Summarizer API 生成要点并补全模板',
        };
      }
    }
  }

  throwIfAborted(params.signal);
  const offline = buildOfflineConvergenceReport(
    params.trail,
    params.nodes,
    params.edges
  );
  if (!streamedAny) {
    emit(offline);
  }
  return {
    fullText: offline,
    engine: 'wiki_mdn',
    fallbackReason: fallbackReason ?? '未配置 Deep BYOK 槽位，已生成本地结构化收敛报告',
  };
}

function buildOfflineTrailAnswer(
  nodes: TrailNode[],
  question: string
): string {
  const tokens = question
    .toLowerCase()
    .split(/[\s,，。？！?!、/]+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 2);

  const scored: Array<{ score: number; text: string }> = [];
  for (const node of nodes) {
    const candidates: Array<{ label: string; content: string }> = [];
    if (node.pageSummary) {
      candidates.push({ label: node.title, content: node.pageSummary });
    }
    for (const lk of node.lookups) {
      candidates.push({
        label: node.title,
        content: `术语 ${lk.term}：${lk.explanation}`,
      });
    }
    for (const tk of node.keyTakeaways) {
      candidates.push({ label: node.title, content: `收获：${tk}` });
    }
    for (const item of candidates) {
      const hay = `${item.label} ${item.content}`.toLowerCase();
      let score = 0;
      for (const tok of tokens) {
        if (hay.includes(tok)) score += tok.length;
      }
      if (score > 0 || tokens.length === 0) {
        scored.push({
          score,
          text: `- ${item.content.slice(0, 180)} [${item.label}]`,
        });
      }
    }
  }

  scored.sort((a, b) => b.score - a.score);
  if (scored.length > 0) {
    return [
      '以下为基于当前思维链本地资料检索到的相关线索（配置 Deep BYOK 或端侧 Gemini Nano 可获得综合对比推理）：',
      ...scored.slice(0, 4).map((item) => item.text),
    ].join('\n');
  }

  return '当前思维链的本地摘要、注脚与收获中暂未找到直接匹配内容。可以先在对应网页记录术语注脚或收获，或在设置页配置 Deep 槽位模型。';
}

export async function askTrailWithRouter(
  params: {
    trail: ThoughtTrail;
    nodes: TrailNode[];
    edges: TrailEdge[];
    question: string;
    history?: TrailChatTurn[];
    onChunk?: (delta: string) => void;
    signal?: AbortSignal;
  },
  deps: RouterDeps = {}
): Promise<DeepTextResult> {
  const db = deps.db ?? getDb();
  const settings = deps.settings ?? (await readAiSettings());
  const nowMs = (deps.now ?? Date.now)();
  const hasPermission = deps.hasPermission ?? hasOriginPermission;
  const slot = settings.deepSlot;
  const prompt = buildAskTrailPrompt({
    trail: params.trail,
    nodes: params.nodes,
    edges: params.edges,
    question: params.question,
    history: params.history,
  });

  let fallbackReason: string | undefined;
  let streamedAny = false;
  const emit = (delta: string): void => {
    streamedAny = true;
    params.onChunk?.(delta);
  };

  if (isByokProvider(slot.provider)) {
    try {
      const res = await runByokSlot(slot, prompt, {
        maxTokens: slot.maxTokens ?? 700,
        onChunk: emit,
        signal: params.signal,
        fetchImpl: deps.fetchImpl,
        hasPermission,
      });
      if (res.fullText) {
        await recordDeepUsage(db, nowMs, res.usage);
        return { fullText: res.fullText, engine: 'byok' };
      }
      fallbackReason = 'Deep 模型返回空内容，已回退本地检索';
    } catch (err) {
      if (params.signal?.aborted) throw err;
      fallbackReason = `${err instanceof Error ? err.message : String(err)}，已回退本地检索`;
    }
  }

  if ((slot.provider === 'builtin_nano' || fallbackReason) && deps.invokeWindowNano && !streamedAny) {
    const nanoRes = await deps
      .invokeWindowNano({
        systemPrompt: prompt.systemPrompt,
        userPrompt: prompt.userPrompt,
        onChunk: emit,
        signal: params.signal,
      })
      .catch(() => null);
    throwIfAborted(params.signal);
    if (nanoRes?.fullText) {
      return {
        fullText: nanoRes.fullText,
        engine: 'gemini_nano',
        fallbackReason,
      };
    }
  }

  throwIfAborted(params.signal);
  const offline = buildOfflineTrailAnswer(params.nodes, params.question);
  if (!streamedAny) {
    emit(offline);
  }
  return {
    fullText: offline,
    engine: 'wiki_mdn',
    fallbackReason: fallbackReason ?? '未配置 Deep 推理模型，已使用本地关键词检索',
  };
}
