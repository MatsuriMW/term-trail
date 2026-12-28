import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  askTrailWithRouter,
  generateTrailConvergenceReport,
} from '../src/ai/deep-router';
import {
  disambiguateSearchQuery,
  resolveTermWithRouter,
} from '../src/ai/router';
import { TermTrailDb } from '../src/shared/db';
import type { AiSettings, ThoughtTrail, TrailEdge, TrailNode } from '../src/shared/models';

function makeSettings(overrides: Partial<AiSettings> = {}): AiSettings {
  return {
    fastSlot: { provider: 'builtin_nano', model: 'gemini-nano' },
    deepSlot: { provider: 'builtin_nano', model: 'gemini-nano' },
    explanationDepth: 'plain',
    showPromptPreview: true,
    ...overrides,
  };
}

describe('AI dual-slot router', () => {
  let db: TermTrailDb;

  beforeEach(async () => {
    db = new TermTrailDb(`ai-router-test-${Math.random()}`);
    await db.open();
  });

  afterEach(async () => {
    db.close();
    await db.delete();
  });

  it('uses Window Nano bridge first, caches for 7 days, and isolates cache by depth & trailContextTerms', async () => {
    const invokeWindowNano = vi.fn(async ({ onChunk }: { onChunk?: (d: string) => void }) => {
      onChunk?.('端侧');
      onChunk?.('解释');
      return { fullText: '端侧解释', usage: { inputTokens: 15, outputTokens: 8 } };
    });

    const settings = makeSettings();
    const first = await resolveTermWithRouter(
      {
        term: 'PagedAttention',
        contextSnippet: 'PagedAttention optimizes KV Cache.',
        trailContextTerms: ['KV Cache'],
        explanationDepth: 'plain',
        url: 'https://example.com/post',
      },
      { db, settings, invokeWindowNano, now: () => Date.UTC(2026, 11, 28) }
    );
    expect(first.engine).toBe('gemini_nano');
    expect(first.cached).toBe(false);
    expect(first.promptPreview).toContain('KV Cache');
    expect(invokeWindowNano).toHaveBeenCalledTimes(1);

    // Identical key hits Dexie cache with zero Nano calls.
    const second = await resolveTermWithRouter(
      {
        term: 'PagedAttention',
        contextSnippet: 'PagedAttention optimizes KV Cache.',
        trailContextTerms: ['KV Cache'],
        explanationDepth: 'plain',
        url: 'https://example.com/post',
      },
      { db, settings, invokeWindowNano, now: () => Date.UTC(2026, 11, 29) }
    );
    expect(second.cached).toBe(true);
    expect(invokeWindowNano).toHaveBeenCalledTimes(1);

    // Different depth ('technical') bypasses the 'plain' cache entry.
    await resolveTermWithRouter(
      {
        term: 'PagedAttention',
        contextSnippet: 'PagedAttention optimizes KV Cache.',
        trailContextTerms: ['KV Cache'],
        explanationDepth: 'technical',
        url: 'https://example.com/post',
      },
      { db, settings, invokeWindowNano, now: () => Date.UTC(2026, 11, 29) }
    );
    expect(invokeWindowNano).toHaveBeenCalledTimes(2);

    const stats = await db.usageStats.get('2026-12');
    expect(stats).toMatchObject({
      requests: 2,
      cacheHits: 1,
      inputTokens: 30,
      outputTokens: 16,
    });
  });

  it('falls back seamlessly to Wiki/MDN when Nano is unavailable or BYOK origin lacks permission', async () => {
    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      if (String(input).includes('developer.mozilla.org/api/v1/search')) {
        return new Response(
          JSON.stringify({
            documents: [
              {
                title: 'Highlight',
                mdn_url: '/en-US/docs/Web/API/Highlight',
                summary: 'Represents a collection of Range objects.',
              },
            ],
          }),
          { status: 200 }
        );
      }
      return new Response('', { status: 404 });
    });

    const res = await resolveTermWithRouter(
      {
        term: 'Highlight API',
        contextSnippet: 'Use Highlight API to paint ranges.',
        url: 'https://example.com/doc',
      },
      {
        db,
        settings: makeSettings({
          fastSlot: {
            provider: 'openai_compatible',
            baseUrl: 'https://ungranted.example.com/v1',
            model: 'gpt-4o-mini',
            apiKey: 'sk-test',
          },
        }),
        hasPermission: async () => false,
        fetchImpl: fetchMock,
        now: () => Date.UTC(2026, 11, 28),
      }
    );

    expect(res.engine).toBe('wiki_mdn');
    expect(res.fallbackReason).toContain('尚未授权域名');
    expect(res.sources[0]?.url).toContain('developer.mozilla.org');
  });

  it('parses disambiguation JSON and falls back cleanly on invalid output or abort', async () => {
    const good = await disambiguateSearchQuery(
      {
        term: 'RAG',
        contextSnippet: 'LLM retrieval augmented generation pipeline.',
        sourceTitle: 'AI Notes',
      },
      {
        settings: makeSettings(),
        invokeWindowNano: async () => ({
          fullText: '```json\n{"searchQuery":"RAG retrieval augmented generation LLM","groupTitle":"大模型检索增强"}\n```',
        }),
      }
    );
    expect(good).toEqual({
      searchQuery: 'RAG retrieval augmented generation LLM',
      groupTitle: '大模型检索增强',
      disambiguated: true,
    });

    const bad = await disambiguateSearchQuery(
      {
        term: 'RAG',
        contextSnippet: 'LLM pipeline.',
        sourceTitle: 'AI Notes',
      },
      {
        settings: makeSettings(),
        invokeWindowNano: async () => {
          throw new Error('offline');
        },
      }
    );
    expect(bad.disambiguated).toBe(false);
    expect(bad.searchQuery).toBe('RAG');
  });

  it('generates convergence report via Deep BYOK, Summarizer fallback, and offline fallback', async () => {
    const trail: ThoughtTrail = {
      id: 't-deep',
      title: 'vLLM 内存机制',
      rootNodeId: 'n1',
      color: 'blue',
      status: 'active',
      createdAt: 1,
      updatedAt: 2,
    };
    const nodes: TrailNode[] = [
      {
        id: 'n1',
        trailId: 't-deep',
        url: 'https://example.com/vllm',
        normalizedUrl: 'https://example.com/vllm',
        title: 'vLLM 博客',
        dwellMs: 18_000,
        isSearchHub: false,
        pageSummary: 'PagedAttention reduces KV Cache fragmentation by paging blocks.',
        lookups: [
          {
            id: 'l1',
            term: 'PagedAttention',
            contextSnippet: 'PagedAttention pages KV Cache.',
            explanation: '将 KV Cache 分页管理的注意力算法。',
            engine: 'wiki_mdn',
            timestamp: 10,
          },
        ],
        keyTakeaways: ['是否会影响小批量延迟？'],
        createdAt: 1,
        lastActiveAt: 2,
      },
      {
        id: 'n2',
        trailId: 't-deep',
        url: 'https://example.com/leaf',
        normalizedUrl: 'https://example.com/leaf',
        title: '未读完参考页',
        dwellMs: 6_000,
        isSearchHub: false,
        lookups: [],
        keyTakeaways: [],
        createdAt: 2,
        lastActiveAt: 2,
      },
    ];
    const edges: TrailEdge[] = [
      {
        id: 'e1',
        trailId: 't-deep',
        fromNodeId: 'n1',
        toNodeId: 'n2',
        trigger: 'term_search',
        term: 'PagedAttention',
        createdAt: 3,
      },
    ];

    const sumRes = await generateTrailConvergenceReport(
      { trail, nodes, edges },
      {
        db,
        settings: makeSettings(),
        invokeWindowSummarizer: async () => '- 端侧 Summarizer 提炼的核心要点。',
      }
    );
    expect(sumRes.engine).toBe('gemini_nano');
    expect(sumRes.fullText).toContain('## 因果与思路收敛');
    expect(sumRes.fullText).toContain('端侧 Summarizer 提炼的核心要点');
    expect(sumRes.fullText).toContain('## 未解悬念与观点冲突');
    expect(sumRes.fullText).toContain('[[PagedAttention]]');

    const askOffline = await askTrailWithRouter(
      { trail, nodes, edges, question: 'PagedAttention 怎么解决碎片？' },
      { db, settings: makeSettings() }
    );
    expect(askOffline.engine).toBe('wiki_mdn');
    expect(askOffline.fullText).toContain('[vLLM 博客]');
  });

  it('aborts deep convergence and ask-trail without emitting offline fallback text', async () => {
    const trail: ThoughtTrail = {
      id: 't-abort',
      title: 'Abort Test',
      rootNodeId: 'n1',
      color: 'blue',
      status: 'active',
      createdAt: 1,
      updatedAt: 1,
    };
    const nodes: TrailNode[] = [
      {
        id: 'n1',
        trailId: 't-abort',
        url: 'https://example.com',
        normalizedUrl: 'https://example.com',
        title: 'Root',
        dwellMs: 1000,
        isSearchHub: false,
        lookups: [],
        keyTakeaways: [],
        createdAt: 1,
        lastActiveAt: 1,
      },
    ];
    const sumController = new AbortController();
    await expect(
      generateTrailConvergenceReport(
        { trail, nodes, edges: [], signal: sumController.signal },
        {
          db,
          settings: makeSettings(),
          invokeWindowNano: async () => {
            sumController.abort();
            return null;
          },
        }
      )
    ).rejects.toThrow(/Abort/i);

    const askController = new AbortController();
    await expect(
      askTrailWithRouter(
        { trail, nodes, edges: [], question: 'why?', signal: askController.signal },
        {
          db,
          settings: makeSettings(),
          invokeWindowNano: async () => {
            askController.abort();
            return null;
          },
        }
      )
    ).rejects.toThrow(/Abort/i);
  });

  it('aborts without falling back to Wiki/MDN or writing cache/usage when invokeWindowNano returns null after abort', async () => {
    const controller = new AbortController();
    const fetchMock = vi.fn<typeof fetch>();
    const invokeWindowNano = vi.fn(async () => {
      controller.abort();
      return null;
    });

    await expect(
      resolveTermWithRouter(
        {
          term: 'SpeculativeDecoding',
          contextSnippet: 'Speculative decoding speeds up LLM inference.',
          url: 'https://example.com/blog',
          signal: controller.signal,
        },
        {
          db,
          settings: makeSettings(),
          invokeWindowNano,
          fetchImpl: fetchMock,
          now: () => Date.UTC(2026, 11, 28),
        }
      )
    ).rejects.toThrow(/Abort/i);

    expect(fetchMock).not.toHaveBeenCalled();
    expect(await db.termCache.count()).toBe(0);
    expect(await db.usageStats.count()).toBe(0);
  });
});
