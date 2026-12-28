import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import {
  DB_TABLE_NAMES,
  SessionStateMutex,
  TermTrailDb,
  buildTermCacheKey,
  createSessionStore,
  pruneExpiredPendingIntents,
  readDbTableCounts,
  type SessionStorageAdapter,
} from '../src/shared/db';

function createMemorySessionStorage(): SessionStorageAdapter {
  const store = new Map<string, unknown>();
  return {
    async get(key) {
      // Introduce microtask jitter so unsynchronized read-modify-write would race.
      await Promise.resolve();
      return { [key]: store.get(key) };
    },
    async set(items) {
      await Promise.resolve();
      for (const [key, value] of Object.entries(items)) {
        store.set(key, structuredClone(value));
      }
    },
  };
}

describe('SessionStateMutex & SessionStore', () => {
  it('serializes 50 concurrent updates without losing any tab/group/intent keys', async () => {
    const store = createSessionStore(createMemorySessionStorage());

    await Promise.all(
      Array.from({ length: 50 }, (_, index) =>
        store.update(async (draft) => {
          // Force interleave opportunities between read and write if mutex were absent.
          if (index % 2 === 0) {
            await new Promise((resolve) => setTimeout(resolve, 1));
          }
          draft.tabToNode[100 + index] = {
            trailId: `trail-${index % 5}`,
            nodeId: `node-${index}`,
          };
          draft.groupToTrail[index] = `trail-${index % 5}`;
          draft.pendingIntents.push({
            id: `intent-${index}`,
            sourceTabId: 100 + index,
            sourceNodeId: `node-${index}`,
            trailId: `trail-${index % 5}`,
            trigger: 'term_search',
            createdAt: 1000 + index,
            expiresAt: 5000 + index,
          });
        })
      )
    );

    const finalState = await store.read();
    expect(Object.keys(finalState.tabToNode)).toHaveLength(50);
    expect(Object.keys(finalState.groupToTrail)).toHaveLength(50);
    expect(finalState.pendingIntents).toHaveLength(50);
    expect(finalState.tabToNode[149]).toEqual({
      trailId: 'trail-4',
      nodeId: 'node-49',
    });
  });

  it('releases mutex after a rejected task so subsequent writes continue cleanly', async () => {
    const mutex = new SessionStateMutex();
    await expect(
      mutex.runExclusive(async () => {
        throw new Error('boom');
      })
    ).rejects.toThrow('boom');

    const result = await mutex.runExclusive(async () => 'recovered');
    expect(result).toBe('recovered');
  });

  it('prunes only expired pending intents', async () => {
    const store = createSessionStore(createMemorySessionStorage());
    await store.update((draft) => {
      draft.pendingIntents = [
        {
          id: 'expired',
          sourceTabId: 1,
          sourceNodeId: 'n1',
          trailId: 't1',
          trigger: 'hyperlink',
          createdAt: 100,
          expiresAt: 999,
        },
        {
          id: 'active',
          sourceTabId: 2,
          sourceNodeId: 'n2',
          trailId: 't1',
          trigger: 'term_search',
          createdAt: 900,
          expiresAt: 5000,
        },
      ];
    });

    const pruned = pruneExpiredPendingIntents(await store.read(), 1000);
    expect(pruned.pendingIntents.map((item) => item.id)).toEqual(['active']);
  });
});

describe('TermTrailDb (Dexie 6-table schema)', () => {
  it('creates all 6 spec tables and supports CRUD plus compound index lookup', async () => {
    const db = new TermTrailDb(`term-trail-test-${Date.now()}`);
    await db.open();

    try {
      const actualTables = db.tables.map((t) => t.name).sort();
      expect(actualTables).toEqual([...DB_TABLE_NAMES].sort());

      const now = Date.now();
      await db.trails.put({
        id: 't1',
        title: 'Web Platform',
        rootNodeId: 'n1',
        color: 'blue',
        status: 'active',
        createdAt: now,
        updatedAt: now,
      });
      await db.nodes.put({
        id: 'n1',
        trailId: 't1',
        url: 'https://developer.mozilla.org/en-US/',
        normalizedUrl: 'https://developer.mozilla.org/en-US',
        title: 'MDN',
        dwellMs: 4200,
        isSearchHub: false,
        lookups: [],
        keyTakeaways: [],
        createdAt: now,
        lastActiveAt: now,
      });
      await db.edges.put({
        id: 'e1',
        trailId: 't1',
        fromNodeId: 'n1',
        toNodeId: 'n2',
        trigger: 'term_search',
        term: 'CSS Highlight',
        createdAt: now,
      });
      const cacheKey = buildTermCacheKey({
        term: 'CSS Highlight',
        contextHash: 'ctx1',
        trailContextHash: 'trail0',
        depth: 'plain',
      });
      await db.termCache.put({
        cacheKey,
        term: 'css highlight',
        contextHash: 'ctx1',
        trailContextHash: 'trail0',
        depth: 'plain',
        explanation: 'Zero-DOM text range styling.',
        engine: 'wiki_mdn',
        createdAt: now,
        expiresAt: now + 7 * 86_400_000,
      });
      await db.termMastery.put({
        term: 'CSS Highlight',
        normalizedTerm: 'css highlight',
        lookupCount: 2,
        status: 'learning',
        lastLookedUpAt: now,
      });
      await db.usageStats.put({
        monthKey: '2026-12',
        requests: 1,
        inputTokens: 80,
        outputTokens: 60,
        cacheHits: 0,
      });

      const counts = await readDbTableCounts(db);
      expect(counts).toEqual({
        trails: 1,
        nodes: 1,
        edges: 1,
        termCache: 1,
        termMastery: 1,
        usageStats: 1,
      });

      const nodeHit = await db.nodes
        .where('[trailId+normalizedUrl]')
        .equals(['t1', 'https://developer.mozilla.org/en-US'])
        .first();
      expect(nodeHit?.id).toBe('n1');

      const cacheHit = await db.termCache
        .where('[term+contextHash+trailContextHash+depth]')
        .equals(['css highlight', 'ctx1', 'trail0', 'plain'])
        .first();
      expect(cacheHit?.cacheKey).toBe(cacheKey);
    } finally {
      db.close();
      await db.delete();
    }
  });
});
