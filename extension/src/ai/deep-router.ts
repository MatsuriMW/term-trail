import { getDb, type TermTrailDb } from '../shared/db';
import type {
  TermEngine,
  ThoughtTrail,
  TrailChatTurn,
  TrailEdge,
  TrailNode,
} from '../shared/models';
import { hasOriginPermission } from './origin-permissions';
import { buildAskTrailPrompt, buildTrailSummaryPrompt } from './prompts';
import { readAiSettings } from './settings-store';
import {
  currentMonthKey,
  isByokProvider,
  runByokSlot,
  throwIfAborted,
  type RouterDeps,
} from './slot-runner';

export interface DeepTextResult {
  fullText: string;
  engine: TermEngine;
  fallbackReason?: string;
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
        cardLines.push(
          `- 问：在「${node.title}」语境下，${term} 是什么？\n  答：${lk.explanation}`
        );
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
    .filter((item) =>
      /(但是|然而|冲突|矛盾|相反|待确认|存疑|疑问|\?|？)/.test(item.tk)
    );
  for (const item of conflictCandidates.slice(0, 3)) {
    unresolvedLines.push(`- [${item.title}] 潜在冲突/疑问：${item.tk}`);
  }
  if (unresolvedLines.length === 0) {
    unresolvedLines.push(
      '- 暂未检测到明显未解分支或显式冲突，可补充个人收获用于交叉检验。'
    );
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

async function recordDeepUsage(
  db: TermTrailDb,
  nowMs: number,
  usage: { inputTokens: number; outputTokens: number }
): Promise<void> {
  const monthKey = currentMonthKey(nowMs);
  const existingStats = await db.usageStats.get(monthKey);
  await db.usageStats.put({
    monthKey,
    requests: (existingStats?.requests ?? 0) + 1,
    inputTokens: (existingStats?.inputTokens ?? 0) + usage.inputTokens,
    outputTokens: (existingStats?.outputTokens ?? 0) + usage.outputTokens,
    cacheHits: existingStats?.cacheHits ?? 0,
  });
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
          fallbackReason:
            fallbackReason ?? '使用 Chrome Summarizer API 生成要点并补全模板',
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
    fallbackReason:
      fallbackReason ?? '未配置 Deep BYOK 槽位，已生成本地结构化收敛报告',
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

  if (
    (slot.provider === 'builtin_nano' || fallbackReason) &&
    deps.invokeWindowNano &&
    !streamedAny
  ) {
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
