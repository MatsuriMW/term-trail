import Dexie, { type Table } from 'dexie';
import type {
  ExplanationDepth,
  LocalUsageStats,
  SessionHotState,
  TermCacheEntry,
  TermMasteryEntry,
  TermTrailDbTableCounts,
  ThoughtTrail,
  TrailEdge,
  TrailNode,
} from './models';

export const TERM_TRAIL_DB_NAME = 'term-trail-db';
export const SESSION_STATE_KEY = 'termTrailSessionHotState';

export const DB_TABLE_NAMES = [
  'trails',
  'nodes',
  'edges',
  'termCache',
  'termMastery',
  'usageStats',
] as const;

export function buildTermCacheKey(params: {
  term: string;
  contextHash: string;
  trailContextHash: string;
  depth: ExplanationDepth;
}): string {
  return [
    params.term.trim().toLowerCase(),
    params.contextHash,
    params.trailContextHash,
    params.depth,
  ].join('|');
}

export class TermTrailDb extends Dexie {
  trails!: Table<ThoughtTrail, string>;
  nodes!: Table<TrailNode, string>;
  edges!: Table<TrailEdge, string>;
  termCache!: Table<TermCacheEntry, string>;
  termMastery!: Table<TermMasteryEntry, string>;
  usageStats!: Table<LocalUsageStats, string>;

  constructor(name = TERM_TRAIL_DB_NAME) {
    super(name);
    this.version(1).stores({
      trails: 'id, status, activeGroupId, updatedAt',
      nodes: 'id, trailId, normalizedUrl, tabId, [trailId+normalizedUrl]',
      edges: 'id, trailId, fromNodeId, toNodeId, [trailId+fromNodeId]',
      termCache:
        'cacheKey, [term+contextHash+trailContextHash+depth], expiresAt',
      termMastery: 'normalizedTerm, status, lastLookedUpAt, lookupCount',
      usageStats: 'monthKey',
    });
    this.version(2).stores({
      nodes: 'id, trailId, normalizedUrl, tabId, anchorScopeId, [trailId+normalizedUrl]',
    });
  }
}

let dbInstance: TermTrailDb | null = null;

export function getDb(): TermTrailDb {
  if (!dbInstance) {
    dbInstance = new TermTrailDb();
  }
  return dbInstance;
}

export async function readDbTableCounts(
  db: TermTrailDb = getDb()
): Promise<TermTrailDbTableCounts> {
  const [trails, nodes, edges, termCache, termMastery, usageStats] =
    await Promise.all([
      db.trails.count(),
      db.nodes.count(),
      db.edges.count(),
      db.termCache.count(),
      db.termMastery.count(),
      db.usageStats.count(),
    ]);

  return { trails, nodes, edges, termCache, termMastery, usageStats };
}

export interface SessionStorageAdapter {
  get(key: string): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
}

/**
 * Serializes concurrent Service Worker read-modify-write cycles on
 * chrome.storage.session so rapid tab/navigation events cannot overwrite each other.
 */
export class SessionStateMutex {
  private tail: Promise<void> = Promise.resolve();

  async runExclusive<T>(task: () => Promise<T>): Promise<T> {
    const previous = this.tail;
    let release!: () => void;
    this.tail = new Promise<void>((resolve) => {
      release = resolve;
    });

    await previous;
    try {
      return await task();
    } finally {
      release();
    }
  }
}

export function createEmptySessionState(): SessionHotState {
  return {
    tabToNode: {},
    groupToTrail: {},
    scopeToTrail: {},
    pendingRedirects: {},
    activeFocusByWindow: {},
    pendingIntents: [],
  };
}

function normalizeSessionState(raw: unknown): SessionHotState {
  if (!raw || typeof raw !== 'object') {
    return createEmptySessionState();
  }

  const candidate = raw as Partial<SessionHotState>;
  return {
    tabToNode:
      candidate.tabToNode && typeof candidate.tabToNode === 'object'
        ? { ...candidate.tabToNode }
        : {},
    groupToTrail:
      candidate.groupToTrail && typeof candidate.groupToTrail === 'object'
        ? { ...candidate.groupToTrail }
        : {},
    scopeToTrail:
      candidate.scopeToTrail && typeof candidate.scopeToTrail === 'object'
        ? { ...candidate.scopeToTrail }
        : {},
    pendingRedirects:
      candidate.pendingRedirects && typeof candidate.pendingRedirects === 'object'
        ? { ...candidate.pendingRedirects }
        : {},
    activeFocus: candidate.activeFocus
      ? { ...candidate.activeFocus }
      : undefined,
    activeFocusByWindow:
      candidate.activeFocusByWindow && typeof candidate.activeFocusByWindow === 'object'
        ? { ...candidate.activeFocusByWindow }
        : {},
    pendingIntents: Array.isArray(candidate.pendingIntents)
      ? [...candidate.pendingIntents]
      : [],
  };
}

export function pruneExpiredPendingIntents(
  state: SessionHotState,
  now = Date.now()
): SessionHotState {
  return {
    ...state,
    pendingIntents: state.pendingIntents.filter(
      (intent) => intent.expiresAt > now
    ),
  };
}

export interface SessionStore {
  read(): Promise<SessionHotState>;
  update(
    mutator: (draft: SessionHotState) => SessionHotState | void | Promise<SessionHotState | void>
  ): Promise<SessionHotState>;
  reset(): Promise<SessionHotState>;
}

export function createSessionStore(
  storage: SessionStorageAdapter,
  key = SESSION_STATE_KEY
): SessionStore {
  const mutex = new SessionStateMutex();

  const readUnlocked = async (): Promise<SessionHotState> => {
    const result = await storage.get(key);
    return normalizeSessionState(result[key]);
  };

  return {
    read(): Promise<SessionHotState> {
      return mutex.runExclusive(readUnlocked);
    },

    update(mutator): Promise<SessionHotState> {
      return mutex.runExclusive(async () => {
        const current = await readUnlocked();
        const nextMaybe = await mutator(current);
        const next = normalizeSessionState(nextMaybe ?? current);
        await storage.set({ [key]: next });
        return next;
      });
    },

    reset(): Promise<SessionHotState> {
      return mutex.runExclusive(async () => {
        const empty = createEmptySessionState();
        await storage.set({ [key]: empty });
        return empty;
      });
    },
  };
}

let defaultSessionStore: SessionStore | null = null;

export function getSessionStore(): SessionStore {
  if (!defaultSessionStore) {
    defaultSessionStore = createSessionStore({
      get: (key) => chrome.storage.session.get(key),
      set: (items) => chrome.storage.session.set(items),
    });
  }
  return defaultSessionStore;
}
