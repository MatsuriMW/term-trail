import type { ExplanationDepth } from '../shared/models';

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
