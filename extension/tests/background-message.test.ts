import 'fake-indexeddb/auto';
import { describe, expect, it, vi } from 'vitest';
import { AI_SETTINGS_STORAGE_KEY } from '../src/ai/settings-store';
import {
  createBackgroundMessageListener,
  isExtensionPageSender,
} from '../src/background/message-router';
import type {
  TabGroupLike,
  TabLike,
  TabsOrchestratorApi,
} from '../src/background/tab-group-orchestrator';
import { TrailEngine } from '../src/background/trail-engine';
import { TermTrailDb, createSessionStore } from '../src/shared/db';

function createMemoryStore() {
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

describe('Background message contract', () => {
  it('calls sidePanel.open synchronously (zero await) and returns false for OPEN_SIDE_PANEL', () => {
    const sidePanelOpen = vi.fn().mockResolvedValue(undefined);
    const listener = createBackgroundMessageListener({
      sidePanelOpen,
      sessionStore: createMemoryStore(),
      readDbCounts: vi.fn(),
    });

    const keepOpen = listener(
      { type: 'OPEN_SIDE_PANEL' },
      { tab: { windowId: 42 } } as chrome.runtime.MessageSender,
      vi.fn()
    );

    // Must already have executed synchronously before any microtask runs.
    expect(sidePanelOpen).toHaveBeenCalledTimes(1);
    expect(sidePanelOpen).toHaveBeenCalledWith({ windowId: 42 });
    expect(keepOpen).toBe(false);
  });

  it('persists and retrieves session hot state via DIAG_SESSION_UPSERT and DIAG_SESSION_GET', async () => {
    const sessionStore = createMemoryStore();
    const broadcastToPanels = vi.fn();
    const listener = createBackgroundMessageListener({
      sidePanelOpen: vi.fn().mockResolvedValue(undefined),
      sessionStore,
      readDbCounts: vi.fn(),
      broadcastToPanels,
    });

    const upsertResponse = await new Promise<{
      ok: boolean;
      state: { tabToNode: Record<number, { trailId: string; nodeId: string }> };
    }>((resolve) => {
      const keepOpen = listener(
        {
          type: 'DIAG_SESSION_UPSERT',
          tabId: 12,
          trailId: 'trail-1',
          nodeId: 'node-1',
          groupId: 9,
        },
        {} as chrome.runtime.MessageSender,
        (resp) => resolve(resp as never)
      );
      expect(keepOpen).toBe(true);
    });

    expect(upsertResponse.ok).toBe(true);
    expect(upsertResponse.state.tabToNode[12]).toEqual({
      trailId: 'trail-1',
      nodeId: 'node-1',
    });
    expect(broadcastToPanels).toHaveBeenCalledWith({
      type: 'TRAIL_UPDATED',
      trailId: 'trail-1',
    });

    const readResponse = await new Promise<{
      ok: boolean;
      state: { groupToTrail: Record<number, string> };
    }>((resolve) => {
      listener(
        { type: 'DIAG_SESSION_GET' },
        {} as chrome.runtime.MessageSender,
        (resp) => resolve(resp as never)
      );
    });

    expect(readResponse.ok).toBe(true);
    expect(readResponse.state.groupToTrail[9]).toBe('trail-1');
  });

  it('restricts AI_TEST_CONNECTION to extension pages without sender.tab', async () => {
    const testSlotConnection = vi.fn().mockResolvedValue({
      ok: true,
      latencyMs: 12,
      detail: 'ok',
    });
    const listener = createBackgroundMessageListener({
      sidePanelOpen: vi.fn().mockResolvedValue(undefined),
      sessionStore: createMemoryStore(),
      readDbCounts: vi.fn(),
      testSlotConnection,
    });

    const tabResp = await new Promise<{ ok: boolean; error?: string }>((resolve) => {
      const keepOpen = listener(
        {
          type: 'AI_TEST_CONNECTION',
          slot: { provider: 'wiki_mdn', model: 'wiki-mdn' },
        },
        { tab: { id: 7, windowId: 1 } } as chrome.runtime.MessageSender,
        (resp) => resolve(resp as never)
      );
      expect(keepOpen).toBe(false);
    });
    expect(tabResp.ok).toBe(false);
    expect(testSlotConnection).not.toHaveBeenCalled();

    const extResp = await new Promise<{ ok: boolean; result?: { ok: boolean } }>(
      (resolve) => {
        const keepOpen = listener(
          {
            type: 'AI_TEST_CONNECTION',
            slot: { provider: 'wiki_mdn', model: 'wiki-mdn' },
          },
          {} as chrome.runtime.MessageSender,
          (resp) => resolve(resp as never)
        );
        expect(keepOpen).toBe(true);
      }
    );
    expect(extResp.ok).toBe(true);
    expect(extResp.result?.ok).toBe(true);
    expect(testSlotConnection).toHaveBeenCalledTimes(1);
  });

  it('restricts PDF_FETCH_BYTES and PANEL_STORE_PAGE_SUMMARY to extension pages without sender.tab', async () => {
    const updateNodePageSummary = vi.fn().mockResolvedValue(true);
    const listener = createBackgroundMessageListener({
      sidePanelOpen: vi.fn().mockResolvedValue(undefined),
      sessionStore: createMemoryStore(),
      readDbCounts: vi.fn(),
      engine: { updateNodePageSummary } as never,
    });

    const pdfResp = await new Promise<{ ok: boolean }>((resolve) => {
      const keepOpen = listener(
        { type: 'PDF_FETCH_BYTES', url: 'https://example.com/a.pdf' },
        { tab: { id: 3, windowId: 1 } } as chrome.runtime.MessageSender,
        (resp) => resolve(resp as never)
      );
      expect(keepOpen).toBe(false);
    });
    expect(pdfResp.ok).toBe(false);

    const summaryResp = await new Promise<{ ok: boolean }>((resolve) => {
      const keepOpen = listener(
        {
          type: 'PANEL_STORE_PAGE_SUMMARY',
          nodeId: 'n1',
          url: 'https://example.com/a.pdf',
          summary: 'test',
        },
        { tab: { id: 3, windowId: 1 } } as chrome.runtime.MessageSender,
        (resp) => resolve(resp as never)
      );
      expect(keepOpen).toBe(false);
    });
    expect(summaryResp.ok).toBe(false);
    expect(updateNodePageSummary).not.toHaveBeenCalled();
  });

  it('allows tab-hosted chrome-extension:// senders and blocks web-tab senders for panel and diagnostic messages', async () => {
    expect(
      isExtensionPageSender({
        tab: { id: 1, windowId: 1 },
        url: 'chrome-extension://abcdefghijklmnop/sidepanel.html',
      } as chrome.runtime.MessageSender)
    ).toBe(true);
    expect(
      isExtensionPageSender({
        tab: { id: 1, windowId: 1 },
        url: 'https://example.com/article',
      } as chrome.runtime.MessageSender)
    ).toBe(false);

    const origChrome = (globalThis as { chrome?: unknown }).chrome;
    (globalThis as { chrome?: unknown }).chrome = {
      runtime: {
        id: 'own-ext-id',
        getURL: (p: string) => `chrome-extension://own-ext-id/${p}`,
      },
    };
    try {
      expect(
        isExtensionPageSender({
          id: 'other-ext-id',
        } as chrome.runtime.MessageSender)
      ).toBe(false);
    } finally {
      (globalThis as { chrome?: unknown }).chrome = origChrome;
    }

    const listener = createBackgroundMessageListener({
      sidePanelOpen: vi.fn().mockResolvedValue(undefined),
      sessionStore: createMemoryStore(),
      readDbCounts: vi.fn(),
      db: {} as never,
      tabsApi: {} as never,
      engine: {
        addTakeaway: vi.fn(),
        renameTrail: vi.fn(),
      } as never,
      toggleActiveTabHighlights: vi.fn(),
    });

    const restrictedMessages = [
      { type: 'PANEL_FOCUS_OR_RESTORE_NODE', trailId: 't1', nodeId: 'n1' },
      { type: 'PANEL_ADD_TAKEAWAY', trailId: 't1', nodeId: 'n1', text: 'hi' },
      { type: 'PANEL_RENAME_TRAIL', trailId: 't1', title: 'new' },
      { type: 'PANEL_TOGGLE_HIGHLIGHTS' },
      { type: 'DIAG_SESSION_GET' },
      { type: 'DIAG_SESSION_UPSERT', tabId: 1, trailId: 't1', nodeId: 'n1' },
      { type: 'DIAG_DB_COUNTS' },
    ];

    for (const msg of restrictedMessages) {
      const resp = await new Promise<{ ok: boolean }>((resolve) => {
        const keepOpen = listener(
          msg,
          {
            tab: { id: 9, windowId: 1 },
            url: 'https://evil.example/page',
          } as chrome.runtime.MessageSender,
          (r) => resolve(r as never)
        );
        expect(keepOpen).toBe(false);
      });
      expect(resp.ok).toBe(false);
    }
  });

  it('appends search suffix on TERM_SEARCH_OPEN without polluting trail title, respects empty suffix, skips direct_ref, and supports Side Panel PDF senders', async () => {
    const origChrome = (globalThis as { chrome?: unknown }).chrome;
    (globalThis as { chrome?: unknown }).chrome = {
      runtime: {
        id: 'own-ext-id',
        getURL: (p: string) => `chrome-extension://own-ext-id/${p}`,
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

    const db = new TermTrailDb(`bg-msg-search-${Math.random()}`);
    await db.open();
    try {
      const sessionStore = createMemoryStore();
      let nextTabId = 20;
      let nextGroupId = 200;
      const tabs = new Map<number, TabLike>([
        [
          1,
          {
            id: 1,
            windowId: 5,
            index: 0,
            groupId: -1,
            url: 'https://example.com/article',
            title: 'Example Article',
          },
        ],
      ]);
      const groups = new Map<number, TabGroupLike>();
      const searchCalls: Array<{ text: string; tabId: number }> = [];

      const tabsApi: TabsOrchestratorApi = {
        async createTab(options) {
          const id = nextTabId++;
          const tab: TabLike = {
            id,
            windowId: options.windowId ?? 5,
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
        async queryTabs() {
          return [tabs.get(1)!];
        },
        async groupTabs(options) {
          const groupId = options.groupId ?? nextGroupId++;
          if (!groups.has(groupId)) {
            groups.set(groupId, { id: groupId, windowId: 5, color: 'blue' });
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

      const engine = new TrailEngine({
        db,
        sessionStore,
        api: tabsApi,
        broadcastToPanels: () => {},
      });

      const sendOpen = (
        listener: ReturnType<typeof createBackgroundMessageListener>,
        msg: Record<string, unknown>,
        sender: chrome.runtime.MessageSender
      ) =>
        new Promise<{ ok: boolean; tabId?: number; error?: string }>((resolve) => {
          listener(msg, sender, (resp) => resolve(resp as never));
        });

      const contentSender = {
        id: 'own-ext-id',
        tab: { id: 1, windowId: 5, index: 0, groupId: -1, url: 'https://example.com/article', title: 'Example Article' },
      } as chrome.runtime.MessageSender;

      // 1. Default suffix ('什么意思') applies to searchQuery, not trail/group title.
      const defaultListener = createBackgroundMessageListener({
        sidePanelOpen: vi.fn().mockResolvedValue(undefined),
        sessionStore,
        readDbCounts: vi.fn(),
        db,
        tabsApi,
        engine,
      });
      const r1 = await sendOpen(
        defaultListener,
        {
          type: 'TERM_SEARCH_OPEN',
          term: 'PagedAttention',
          contextSnippet: 'PagedAttention manages KV Cache.',
          sourceUrl: 'https://example.com/article',
          sourceTitle: 'Example Article',
          mode: 'search',
        },
        contentSender
      );
      expect(r1.ok).toBe(true);
      expect(searchCalls[0]?.text).toBe('PagedAttention 什么意思');
      const trails = await db.trails.toArray();
      expect(trails[0]?.title).toBe('PagedAttention');
      expect(groups.get(trails[0]!.activeGroupId!)?.title).toBe('PagedAttention');

      // 2. Empty suffix disables suffix cleanly.
      const emptySuffixListener = createBackgroundMessageListener({
        sidePanelOpen: vi.fn().mockResolvedValue(undefined),
        sessionStore,
        readDbCounts: vi.fn(),
        db,
        tabsApi,
        engine,
        getSearchSuffix: async () => '',
      });
      const r2 = await sendOpen(
        emptySuffixListener,
        {
          type: 'TERM_SEARCH_OPEN',
          term: 'KV Cache',
          contextSnippet: 'KV Cache stores attention keys.',
          sourceUrl: 'https://example.com/article',
          sourceTitle: 'Example Article',
          mode: 'search',
        },
        contentSender
      );
      expect(r2.ok).toBe(true);
      expect(searchCalls[1]?.text).toBe('KV Cache');

      // 3. direct_ref does NOT invoke searchQuery or append suffix.
      const r3 = await sendOpen(
        defaultListener,
        {
          type: 'TERM_SEARCH_OPEN',
          term: 'Defuddle',
          contextSnippet: 'Defuddle extracts readable text.',
          sourceUrl: 'https://example.com/article',
          sourceTitle: 'Example Article',
          mode: 'direct_ref',
          targetUrl: 'https://en.wikipedia.org/wiki/Defuddle',
        },
        contentSender
      );
      expect(r3.ok).toBe(true);
      expect(searchCalls).toHaveLength(2);

      // 4. Side Panel extension page sender (!sender.tab) resolves active tab via queryTabs.
      const r4 = await sendOpen(
        defaultListener,
        {
          type: 'TERM_SEARCH_OPEN',
          term: 'SpeculativeDecoding',
          contextSnippet: 'PDF excerpt.',
          sourceUrl: 'https://example.com/paper.pdf',
          sourceTitle: 'Paper PDF',
          mode: 'search',
          windowId: 5,
        },
        { id: 'own-ext-id' } as chrome.runtime.MessageSender
      );
      expect(r4.ok).toBe(true);
      expect(searchCalls).toHaveLength(3);
      expect(searchCalls[2]?.text).toBe('SpeculativeDecoding 什么意思');
    } finally {
      db.close();
      await db.delete();
      (globalThis as { chrome?: unknown }).chrome = origChrome;
    }
  });
});
