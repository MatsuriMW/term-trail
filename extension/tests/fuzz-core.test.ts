import { describe, expect, it } from 'vitest';
import { parseSseStream } from '../src/ai/sse-parser';
import {
  buildTermCacheKey,
  createSessionStore,
  pruneExpiredPendingIntents,
  type SessionStorageAdapter,
} from '../src/shared/db';
import { exportTrailToMarkdown } from '../src/shared/export-markdown';
import { isExcludedUrl } from '../src/shared/privacy';
import { detectSearchHub, normalizeUrl } from '../src/shared/url-utils';

function createRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function readSeedConfig(): { seed: number; iters: number } {
  const seedRaw = Number(process.env.FUZZ_SEED ?? '20261228');
  const itersRaw = Number(process.env.FUZZ_ITERS ?? '200');
  return {
    seed: Number.isFinite(seedRaw) ? seedRaw : 20261228,
    iters: Number.isFinite(itersRaw) && itersRaw > 0 ? Math.floor(itersRaw) : 200,
  };
}

function createMemoryStorage(): SessionStorageAdapter {
  const map = new Map<string, unknown>();
  return {
    async get(key) {
      await Promise.resolve();
      return { [key]: map.get(key) };
    },
    async set(items) {
      await Promise.resolve();
      for (const [k, v] of Object.entries(items)) {
        map.set(k, structuredClone(v));
      }
    },
  };
}

describe('Deterministic core fuzz invariants', () => {
  it('SessionStateMutex preserves every concurrent key mutation under random interleaving', async () => {
    const { seed, iters } = readSeedConfig();
    const rng = createRng(seed);
    const store = createSessionStore(createMemoryStorage());

    const expectedKeys: number[] = [];
    const tasks = Array.from({ length: iters }, (_, i) => {
      const tabId = 1000 + i;
      expectedKeys.push(tabId);
      const delayMs = Math.floor(rng() * 3);
      return store.update(async (draft) => {
        if (delayMs > 0) await new Promise((r) => setTimeout(r, delayMs));
        draft.tabToNode[tabId] = { trailId: `t-${i % 7}`, nodeId: `n-${i}` };
      });
    });

    await Promise.all(tasks);
    const finalState = await store.read();
    for (const tabId of expectedKeys) {
      expect(finalState.tabToNode[tabId]).toBeDefined();
    }
  });

  it('pruneExpiredPendingIntents keeps strictly future intents and drops expired ones', async () => {
    const { seed, iters } = readSeedConfig();
    const rng = createRng(seed + 1);
    const store = createSessionStore(createMemoryStorage());
    const now = 50_000;

    let expectedAlive = 0;
    await store.update((draft) => {
      for (let i = 0; i < iters; i++) {
        const expiresAt = now + Math.floor((rng() - 0.5) * 10_000);
        if (expiresAt > now) expectedAlive++;
        draft.pendingIntents.push({
          id: `i-${i}`,
          sourceTabId: i,
          sourceNodeId: `n-${i}`,
          trailId: 't-fuzz',
          trigger: 'hyperlink',
          createdAt: now - 1000,
          expiresAt,
        });
      }
    });

    const pruned = pruneExpiredPendingIntents(await store.read(), now);
    expect(pruned.pendingIntents).toHaveLength(expectedAlive);
    expect(pruned.pendingIntents.every((item) => item.expiresAt > now)).toBe(true);
  });

  it('buildTermCacheKey is deterministic and case/whitespace-normalized', () => {
    const { seed, iters } = readSeedConfig();
    const rng = createRng(seed + 2);
    for (let i = 0; i < iters; i++) {
      const token = `Term_${Math.floor(rng() * 9999)}`;
      const a = buildTermCacheKey({
        term: `  ${token.toUpperCase()}  `,
        contextHash: 'h1',
        trailContextHash: 't1',
        depth: i % 2 === 0 ? 'plain' : 'technical',
      });
      const b = buildTermCacheKey({
        term: token.toLowerCase(),
        contextHash: 'h1',
        trailContextHash: 't1',
        depth: i % 2 === 0 ? 'plain' : 'technical',
      });
      expect(a).toBe(b);
    }
  });

  it('isExcludedUrl blocks non-http(s), localhost, and sensitive hosts across random inputs', () => {
    const { seed, iters } = readSeedConfig();
    const rng = createRng(seed + 3);
    const blocked = [
      'chrome://extensions',
      'about:blank',
      'https://mail.google.com/mail/u/0/',
      'https://my.1password.com/vault',
      'https://vault.bitwarden.com/',
      'http://localhost:3000/app',
      'http://127.0.0.1:8080/api',
    ];
    for (let i = 0; i < iters; i++) {
      const sample = blocked[Math.floor(rng() * blocked.length)]!;
      expect(isExcludedUrl(sample)).toBe(true);
    }
    expect(isExcludedUrl('https://developer.mozilla.org/en-US/')).toBe(false);
    expect(isExcludedUrl('https://example.com/article')).toBe(false);
  });

  it('normalizeUrl is idempotent and strips tracking parameters under randomized queries', () => {
    const { seed, iters } = readSeedConfig();
    const rng = createRng(seed + 4);
    for (let i = 0; i < iters; i++) {
      const k = Math.floor(rng() * 999);
      const raw = `HTTPS://Example.COM:443/docs/p${k}/?utm_source=x&fbclid=${k}&b=2&a=1#frag-${k}`;
      const once = normalizeUrl(raw);
      const twice = normalizeUrl(once);
      expect(once).toBe(twice);
      expect(once).not.toContain('utm_source');
      expect(once).not.toContain('fbclid');
      expect(once).not.toContain('#frag');
      expect(once.endsWith('?a=1&b=2')).toBe(true);
    }
  });

  it('detectSearchHub and exportTrailToMarkdown remain invariant on randomized titles', () => {
    const { seed, iters } = readSeedConfig();
    const rng = createRng(seed + 5);
    expect(detectSearchHub('https://www.google.com/search?q=PagedAttention').isSearchHub).toBe(true);
    for (let i = 0; i < Math.min(iters, 60); i++) {
      const suffix = `item-${Math.floor(rng() * 10000)}`;
      const md = exportTrailToMarkdown(
        { id: 't-1', title: `Title "${suffix}"`, rootNodeId: 'n-1', color: 'blue', status: 'active', createdAt: 1, updatedAt: 2 },
        [{ id: 'n-1', trailId: 't-1', url: `https://example.com/${suffix}`, normalizedUrl: `https://example.com/${suffix}`, title: `Node "${suffix}"`, dwellMs: i * 500, isSearchHub: false, lookups: [], keyTakeaways: [], createdAt: 1, lastActiveAt: 2 }],
        []
      );
      expect(md).toContain('```mermaid\nflowchart TD');
      expect(md).not.toContain(`["Node "${suffix}""]`);
    }
  });

  it('parseSseStream reassembles random multi-byte UTF-8 chunk boundaries identically', async () => {
    const { seed, iters } = readSeedConfig();
    const rng = createRng(seed + 6);
    const encoder = new TextEncoder();
    const payload = 'data: {"t":"端侧推理"}\r\n\r\ndata: {"t":"分页缓存与流式输出"}\n\ndata: [DONE]\n\n';
    const bytes = encoder.encode(payload);

    for (let i = 0; i < Math.min(iters, 60); i++) {
      const chunks: Uint8Array[] = [];
      let offset = 0;
      while (offset < bytes.length) {
        const size = 1 + Math.floor(rng() * 11);
        chunks.push(bytes.slice(offset, offset + size));
        offset += size;
      }
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          for (const c of chunks) controller.enqueue(c);
          controller.close();
        },
      });
      const events: string[] = [];
      await parseSseStream(stream, (ev) => events.push(ev.data));
      expect(events).toEqual(['{"t":"端侧推理"}', '{"t":"分页缓存与流式输出"}']);
    }
  });
});
