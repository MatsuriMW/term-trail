import type {
  ExplanationDepth,
  ThoughtTrail,
  TrailChatTurn,
  TrailEdge,
  TrailNode,
} from '../shared/models';

export interface BuiltPrompt {
  systemPrompt: string;
  userPrompt: string;
  preview: string;
}

export const DISAMBIGUATE_RESPONSE_SCHEMA: Record<string, unknown> = {
  type: 'object',
  properties: {
    searchQuery: { type: 'string' },
    groupTitle: { type: 'string' },
  },
  required: ['searchQuery', 'groupTitle'],
  additionalProperties: false,
};

export function buildProgressiveTermPrompt(params: {
  term: string;
  contextSnippet: string;
  trailContextTerms?: string[];
  depth: ExplanationDepth;
}): BuiltPrompt {
  const term = params.term.trim();
  const contextSnippet = params.contextSnippet.trim().slice(0, 200);
  const trailTerms = (params.trailContextTerms ?? [])
    .map((t) => t.trim())
    .filter((t) => t && t.toLowerCase() !== term.toLowerCase())
    .slice(0, 5);

  const depthInstruction =
    params.depth === 'technical'
      ? '使用精确的工程或学术定义，点明核心机制与适用边界，避免泛化比喻。'
      : '使用通俗直观的中文解释，必要时用一句生活或工程直觉帮助理解。';

  const systemPrompt = [
    '你是嵌入浏览器阅读侧的术语解释助手。',
    '请仅基于提供的术语、<=200 字原文语境和前序已读概念输出 2 句简洁中文解释（不要标题、列表或客套话）。',
    depthInstruction,
  ].join('\n');

  const lines = [
    `术语：${term}`,
    `原文语境：${contextSnippet || '（无额外语境）'}`,
  ];
  if (trailTerms.length > 0) {
    lines.push(`同链前序已读概念（可递进关联，勿重复展开）：${trailTerms.join('、')}`);
  }
  const userPrompt = lines.join('\n');
  const preview = `[${params.depth === 'technical' ? '专业' : '通俗'}]\n${userPrompt}`;

  return { systemPrompt, userPrompt, preview };
}

export function buildDisambiguateQueryPrompt(params: {
  term: string;
  contextSnippet: string;
}): BuiltPrompt {
  const term = params.term.trim();
  const contextSnippet = params.contextSnippet.trim().slice(0, 200);
  const systemPrompt =
    '你是搜索词消歧助手。只输出 JSON：{"searchQuery":"更精准的检索词","groupTitle":"6到10字中文组名"}，不要 Markdown 代码块。';
  const userPrompt = `术语：${term}\n原文语境：${contextSnippet || '（无）'}`;
  return { systemPrompt, userPrompt, preview: userPrompt };
}

function formatTrailDigestForPrompt(
  trail: ThoughtTrail,
  nodes: TrailNode[],
  edges: TrailEdge[]
): string {
  const nodeById = new Map(nodes.map((n) => [n.id, n]));
  const lines: string[] = [`思维链标题：${trail.title}`];

  lines.push('\n节点列表（标题｜状态｜摘要/注脚/收获）：');
  for (const node of nodes.slice(0, 20)) {
    const status = node.tabId !== undefined ? '打开中' : '已关闭';
    const pieces: string[] = [`- [${node.title}] (${status})`];
    if (node.pageSummary) {
      pieces.push(`摘要：${node.pageSummary.slice(0, 260)}`);
    }
    if (node.lookups.length > 0) {
      pieces.push(
        `注脚：${node.lookups
          .slice(0, 5)
          .map((lk) => `${lk.term}=${lk.explanation.slice(0, 80)}`)
          .join('；')}`
      );
    }
    if (node.keyTakeaways.length > 0) {
      pieces.push(`收获：${node.keyTakeaways.slice(0, 4).join('；')}`);
    }
    lines.push(pieces.join(' ｜ '));
  }

  if (edges.length > 0) {
    lines.push('\n跳转路径：');
    for (const edge of edges.slice(0, 24)) {
      const from = nodeById.get(edge.fromNodeId)?.title ?? edge.fromNodeId;
      const to = nodeById.get(edge.toNodeId)?.title ?? edge.toNodeId;
      const label = edge.term || edge.searchQuery || edge.trigger;
      lines.push(`- ${from} --(${label})--> ${to}`);
    }
  }

  return lines.join('\n');
}

export function buildTrailSummaryPrompt(params: {
  trail: ThoughtTrail;
  nodes: TrailNode[];
  edges: TrailEdge[];
}): BuiltPrompt {
  const systemPrompt = [
    '你是研究阅读助手，请根据用户的跨网站浏览思维链生成一份紧凑的中文收敛报告。',
    '严格使用以下 3 个二级标题（不要增减标题，不要写客套开场）：',
    '## 因果与思路收敛',
    '## 未解悬念与观点冲突',
    '## Obsidian 双链与复习卡草稿',
    '第三节使用 [[概念名]] 双链，并给出 2–3 条问答式复习草稿。',
  ].join('\n');

  const userPrompt = formatTrailDigestForPrompt(
    params.trail,
    params.nodes,
    params.edges
  );
  return { systemPrompt, userPrompt, preview: userPrompt };
}

export function buildAskTrailPrompt(params: {
  trail: ThoughtTrail;
  nodes: TrailNode[];
  edges: TrailEdge[];
  question: string;
  history?: TrailChatTurn[];
}): BuiltPrompt {
  const systemPrompt = [
    '你是基于当前浏览器 Tab Group 思维链资料的跨页问答助手。',
    '仅依据提供的页面摘要、注脚、收获与路径回答；证据不足时直接说明缺口。',
    '引用证据时在句末标注 [页面标题]。回答保持简洁清晰，中文输出。',
  ].join('\n');

  const rankedNodes = [...params.nodes]
    .sort((a, b) => {
      const score = (n: TrailNode): number =>
        (n.pageSummary ? 4 : 0) + n.lookups.length * 2 + n.keyTakeaways.length * 2 + (n.dwellMs >= 3000 ? 1 : 0);
      return score(b) - score(a);
    })
    .slice(0, 5);

  const contextBlock = formatTrailDigestForPrompt(
    params.trail,
    rankedNodes,
    params.edges
  );

  const historyLines = (params.history ?? [])
    .slice(-4)
    .map((t) => `${t.role === 'user' ? '用户' : '助手'}：${t.content.slice(0, 260)}`);

  const userParts = [contextBlock];
  if (historyLines.length > 0) {
    userParts.push(`\n近期对话：\n${historyLines.join('\n')}`);
  }
  userParts.push(`\n问题：${params.question.trim()}`);
  const userPrompt = userParts.join('\n');

  return { systemPrompt, userPrompt, preview: userPrompt };
}
