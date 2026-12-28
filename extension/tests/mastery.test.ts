// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { TermTrailDb } from '../src/shared/db';
import {
  exportBlindSpotsToFlashcardsMarkdown,
  readMasterySnapshot,
  setTermMasteryStatus,
} from '../src/shared/mastery';
import { scanBlockForTerms } from '../src/shared/term-scanner';

describe('cognitive blind-spot mastery & scanner integration', () => {
  let db: TermTrailDb;

  beforeEach(async () => {
    db = new TermTrailDb(`mastery-test-${Math.random()}`);
    await db.open();
  });

  afterEach(async () => {
    db.close();
    await db.delete();
  });

  it('tracks >=2 lookup blind spots, silences known terms, and exports flashcards Markdown', async () => {
    await db.termMastery.bulkPut([
      {
        term: 'PagedAttention',
        normalizedTerm: 'pagedattention',
        lookupCount: 3,
        status: 'learning',
        lastLookedUpAt: 100,
      },
      {
        term: 'KV Cache',
        normalizedTerm: 'kv cache',
        lookupCount: 2,
        status: 'learning',
        lastLookedUpAt: 90,
      },
      {
        term: 'JSON',
        normalizedTerm: 'json',
        lookupCount: 5,
        status: 'known',
        lastLookedUpAt: 80,
      },
      {
        term: 'RAG',
        normalizedTerm: 'rag',
        lookupCount: 1,
        status: 'learning',
        lastLookedUpAt: 70,
      },
    ]);

    const snap = await readMasterySnapshot(db);
    expect(snap.knownTerms).toEqual(['json']);
    expect(snap.blindSpots.map((b) => b.normalizedTerm)).toEqual([
      'pagedattention',
      'kv cache',
    ]);

    const md = exportBlindSpotsToFlashcardsMarkdown(
      await db.termMastery.toArray(),
      [
        {
          id: 'n1',
          trailId: 't1',
          url: 'https://example.com/vllm',
          normalizedUrl: 'https://example.com/vllm',
          title: 'vLLM Paper',
          dwellMs: 5000,
          isSearchHub: false,
          lookups: [
            {
              id: 'l1',
              term: 'PagedAttention',
              contextSnippet: 'PagedAttention manages KV Cache blocks.',
              explanation: '分页管理 KV Cache 的注意力机制。',
              engine: 'wiki_mdn',
              timestamp: 100,
            },
          ],
          keyTakeaways: [],
          createdAt: 1,
          lastActiveAt: 1,
        },
      ],
      []
    );
    expect(md).toContain('## [[PagedAttention]]（已查 3 次）');
    expect(md).toContain('分页管理 KV Cache 的注意力机制。');
    expect(md).not.toContain('[[JSON]]');
    expect(md).not.toContain('[[RAG]]');

    await setTermMasteryStatus(db, 'PagedAttention', 'known', 200);
    const updated = await readMasterySnapshot(db);
    expect(updated.knownTerms).toContain('pagedattention');
    expect(updated.blindSpots.map((b) => b.normalizedTerm)).toEqual(['kv cache']);
  });

  it('prioritizes blind-spot terms and skips known terms in scanBlockForTerms', () => {
    const p = document.createElement('p');
    p.textContent = 'Modern JSON RPC uses HTTP and TLS before invoking PagedAttention kernels.';
    const seen = new Set<string>();
    const matches = scanBlockForTerms(p, seen, {
      maxPerBlock: 2,
      knownTerms: new Set(['json', 'rpc']),
      blindSpotTerms: new Set(['pagedattention']),
    });
    const terms = matches.map((m) => m.normalizedTerm);
    expect(terms).toContain('pagedattention');
    expect(terms).not.toContain('json');
    expect(terms).not.toContain('rpc');
    expect(terms).toHaveLength(2);
  });

  it('rejects empty or whitespace-only terms in setTermMasteryStatus', async () => {
    await expect(setTermMasteryStatus(db, '   ', 'known', 100)).rejects.toThrow(
      /empty/i
    );
    expect(await db.termMastery.count()).toBe(0);
  });
});
