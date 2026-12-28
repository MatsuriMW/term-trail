import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  disambiguateSearchQuery,
  resolveTermWithRouter,
} from '../src/ai/router';
import { TermTrailDb } from '../src/shared/db';
import type { AiSettings } from '../src/shared/models';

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
