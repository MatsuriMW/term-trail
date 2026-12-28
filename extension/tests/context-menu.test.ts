import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AI_SETTINGS_STORAGE_KEY } from '../src/ai/settings-store';
import {
  CONTEXT_MENU_DEEP_DIVE_ID,
  CONTEXT_MENU_DEEP_DIVE_TITLE,
  CONTEXT_MENU_DOCUMENT_PATTERNS,
  handleContextMenuDeepDive,
  normalizeContextMenuTerm,
  registerDeepDiveContextMenu,
  type ContextMenusApi,
} from '../src/background/context-menu';
import type {
  TabGroupLike,
  TabLike,
  TabsOrchestratorApi,
} from '../src/background/tab-group-orchestrator';
import { TrailEngine } from '../src/background/trail-engine';
import { TermTrailDb, createSessionStore } from '../src/shared/db';

function createMemorySessionStore() {
  const map = new Map<string, unknown>();
  return createSessionStore({
    async get(key) {
      return { [key]: map.get(key) };
    },
    async set(items) {
      for (const [k, v] of Object.entries(items)) {
        map.set(k, structuredClone(v));
      }
    },
  });
}

function createFakeTabsEnv(initialTabs: TabLike[]) {
  let nextTabId = 20;
  let nextGroupId = 200;
  const tabs = new Map<number, TabLike>(initialTabs.map((t) => [t.id!, t]));
  const groups = new Map<number, TabGroupLike>();
  const searchCalls: Array<{ text: string; tabId: number }> = [];
  const groupCalls: chrome.tabs.GroupOptions[] = [];

  const tabsApi: TabsOrchestratorApi = {
    async createTab(options) {
      const id = nextTabId++;
      const tab: TabLike = {
        id,
        windowId: options.windowId ?? 1,
        index: options.index ?? tabs.size,
        groupId: -1,
        url: options.url,
        title: options.url,
      };
      tabs.set(id, tab);
      return tab;
    },
    async getTab(tabId) {
      const tab = tabs.get(tabId);
      if (!tab) throw new Error(`Tab ${tabId} not found`);
      return tab;
    },
    async updateTab(tabId) {
      return tabs.get(tabId);
    },
    async groupTabs(options) {
      groupCalls.push(options);
      const groupId = options.groupId ?? nextGroupId++;
      if (!groups.has(groupId)) {
        groups.set(groupId, { id: groupId, windowId: 1, color: 'blue' });
      }
      const ids = Array.isArray(options.tabIds) ? options.tabIds : [options.tabIds];
      for (const id of ids) {
        const tab = tabs.get(id);
        if (tab) tab.groupId = groupId;
      }
      return groupId;
    },
    async getTabGroup(groupId) {
      const group = groups.get(groupId);
      if (!group) throw new Error(`Group ${groupId} not found`);
      return group;
    },
    async updateTabGroup(groupId, options) {
      const group = groups.get(groupId);
      if (!group) throw new Error(`Group ${groupId} not found`);
      if (options.title !== undefined) group.title = options.title;
      if (options.color !== undefined) group.color = options.color;
      return group;
    },
    async focusWindow() {},
    async searchQuery(options) {
      searchCalls.push(options);
    },
    async sleep() {},
  };

  return { tabs, groups, searchCalls, groupCalls, tabsApi };
}

describe('Context menu deep dive', () => {
  let db: TermTrailDb;
  let origChrome: unknown;

  beforeEach(async () => {
    origChrome = (globalThis as { chrome?: unknown }).chrome;
    (globalThis as { chrome?: unknown }).chrome = {
      runtime: {
        id: 'own-ext-id',
        lastError: undefined,
      },
      storage: {
        local: {
          get: vi.fn().mockResolvedValue({
            [AI_SETTINGS_STORAGE_KEY]: {
              fastSlot: { provider: 'wiki_mdn', model: 'wiki-mdn' },
              deepSlot: { provider: 'wiki_mdn', model: 'wiki-mdn' },
              explanationDepth: 'plain',
              showPromptPreview: false,
            },
          }),
        },
      },
    };
    db = new TermTrailDb(`context-menu-test-${Math.random()}`);
    await db.open();
  });

  afterEach(async () => {
    db.close();
    await db.delete();
    (globalThis as { chrome?: unknown }).chrome = origChrome;
  });

  it('registers a single top-level selection menu item without parentId', () => {
    const calls: string[] = [];
    const created: chrome.contextMenus.CreateProperties[] = [];
    const api: ContextMenusApi = {
      removeAll(cb) {
        calls.push('removeAll');
        cb?.();
      },
      create(props, cb) {
        calls.push('create');
        created.push(props);
        cb?.();
        return props.id ?? 1;
      },
    };

    registerDeepDiveContextMenu(api);

    expect(calls).toEqual(['removeAll', 'create']);
    expect(created).toHaveLength(1);
    expect(created[0]).toEqual({
      id: CONTEXT_MENU_DEEP_DIVE_ID,
      title: CONTEXT_MENU_DEEP_DIVE_TITLE,
      contexts: ['selection'],
      documentUrlPatterns: [...CONTEXT_MENU_DOCUMENT_PATTERNS],
    });
    expect(created[0]?.parentId).toBeUndefined();
  });

  it('normalizes whitespace and caps selection text at 80 Unicode code points', () => {
    expect(normalizeContextMenuTerm(undefined)).toBe('');
    expect(normalizeContextMenuTerm('   \n\t  ')).toBe('');
    expect(normalizeContextMenuTerm('  Paged\n   Attention\tAPI  ')).toBe(
      'Paged Attention API'
    );
    const longEmoji = '测'.repeat(90);
    expect(Array.from(normalizeContextMenuTerm(longEmoji))).toHaveLength(80);
  });

  it('uses content selection context on normal pages and appends default suffix without polluting group title', async () => {
    const sourceTab: TabLike = {
      id: 1,
      windowId: 1,
      index: 0,
      groupId: -1,
      url: 'https://example.com/article?utm_source=x',
      title: 'Raw Title',
    };
    const env = createFakeTabsEnv([sourceTab]);
    const sessionStore = createMemorySessionStore();
    const engine = new TrailEngine({
      db,
      sessionStore,
      api: env.tabsApi,
      broadcastToPanels: () => {},
    });
    const requestSelectionContext = vi.fn().mockResolvedValue({
      ok: true,
      contextSnippet: 'PagedAttention manages KV Cache blocks efficiently.',
      sourceUrl: 'https://example.com/article',
      sourceTitle: 'Clean Article Title',
      anchorScopeId: 'page',
      isMultiTopicFeed: false,
    });

    const newTab = await handleContextMenuDeepDive(
      {
        db,
        sessionStore,
        tabsApi: env.tabsApi,
        engine,
        requestSelectionContext,
      },
      {
        menuItemId: CONTEXT_MENU_DEEP_DIVE_ID,
        selectionText: '  PagedAttention  ',
        pageUrl: sourceTab.url,
      },
      sourceTab
    );

    expect(newTab?.id).toBeDefined();
    expect(requestSelectionContext).toHaveBeenCalledWith(1, 'PagedAttention');
    expect(env.searchCalls).toHaveLength(1);
    expect(env.searchCalls[0]?.text).toBe('PagedAttention 什么意思');
    expect(env.groupCalls[0]?.tabIds).toEqual([1, newTab!.id]);
    const trails = await db.trails.toArray();
    expect(trails[0]?.title).toBe('PagedAttention');
    expect(env.groups.get(trails[0]!.activeGroupId!)?.title).toBe('PagedAttention');
  });

  it('keeps multi-topic feed source tab ungrouped on X/Twitter', async () => {
    const feedTab: TabLike = {
      id: 2,
      windowId: 1,
      index: 0,
      groupId: -1,
      url: 'https://x.com/home',
      title: 'Home / X',
    };
    const env = createFakeTabsEnv([feedTab]);
    const sessionStore = createMemorySessionStore();
    const engine = new TrailEngine({
      db,
      sessionStore,
      api: env.tabsApi,
      broadcastToPanels: () => {},
    });

    const newTab = await handleContextMenuDeepDive(
      {
        db,
        sessionStore,
        tabsApi: env.tabsApi,
        engine,
        requestSelectionContext: async () => ({
          ok: true,
          contextSnippet: 'Tweet about FlashAttention.',
          sourceUrl: 'https://x.com/alice/status/12345',
          sourceTitle: 'Alice on X',
          anchorScopeId: 'tweet-12345',
          isMultiTopicFeed: true,
        }),
      },
      {
        menuItemId: CONTEXT_MENU_DEEP_DIVE_ID,
        selectionText: 'FlashAttention',
        pageUrl: feedTab.url,
      },
      feedTab
    );

    expect(newTab?.id).toBeDefined();
    expect(feedTab.groupId).toBe(-1);
    expect(env.groupCalls[0]?.tabIds).toEqual([newTab!.id]);
    expect(env.searchCalls[0]?.text).toBe('FlashAttention 什么意思');
  });

  it('falls back cleanly when selection context request fails (e.g. PDF viewer) and respects empty suffix', async () => {
    const pdfTab: TabLike = {
      id: 3,
      windowId: 1,
      index: 0,
      groupId: -1,
      url: 'https://arxiv.org/pdf/2309.06180.pdf',
      title: 'vLLM Paper',
    };
    const env = createFakeTabsEnv([pdfTab]);
    const sessionStore = createMemorySessionStore();
    const engine = new TrailEngine({
      db,
      sessionStore,
      api: env.tabsApi,
      broadcastToPanels: () => {},
    });

    const newTab = await handleContextMenuDeepDive(
      {
        db,
        sessionStore,
        tabsApi: env.tabsApi,
        engine,
        getSearchSuffix: async () => '',
        requestSelectionContext: async () => {
          throw new Error('Could not establish connection');
        },
      },
      {
        menuItemId: CONTEXT_MENU_DEEP_DIVE_ID,
        selectionText: 'KV Cache',
        pageUrl: pdfTab.url,
      },
      pdfTab
    );

    expect(newTab?.id).toBeDefined();
    expect(env.searchCalls[0]?.text).toBe('KV Cache');
  });

  it('blocks excluded/sensitive URLs and ignores unknown menu items or empty selection', async () => {
    const env = createFakeTabsEnv([]);
    const sessionStore = createMemorySessionStore();
    const engine = new TrailEngine({
      db,
      sessionStore,
      api: env.tabsApi,
      broadcastToPanels: () => {},
    });
    const deps = { db, sessionStore, tabsApi: env.tabsApi, engine };

    expect(
      await handleContextMenuDeepDive(
        deps,
        { menuItemId: 'other-item', selectionText: 'Term', pageUrl: 'https://example.com' },
        { id: 1, windowId: 1, index: 0, groupId: -1, url: 'https://example.com' }
      )
    ).toBeNull();

    expect(
      await handleContextMenuDeepDive(
        deps,
        { menuItemId: CONTEXT_MENU_DEEP_DIVE_ID, selectionText: '   ', pageUrl: 'https://example.com' },
        { id: 1, windowId: 1, index: 0, groupId: -1, url: 'https://example.com' }
      )
    ).toBeNull();

    const blockedUrls = [
      'https://mail.google.com/mail/u/0/#inbox',
      'http://localhost:3000/app',
      'chrome://settings',
      'file:///etc/passwd',
    ];
    for (const url of blockedUrls) {
      expect(
        await handleContextMenuDeepDive(
          deps,
          { menuItemId: CONTEXT_MENU_DEEP_DIVE_ID, selectionText: 'SecretTerm', pageUrl: url },
          { id: 1, windowId: 1, index: 0, groupId: -1, url }
        )
      ).toBeNull();
    }

    expect(env.searchCalls).toHaveLength(0);
  });
});
