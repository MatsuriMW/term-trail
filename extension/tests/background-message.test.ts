import { describe, expect, it, vi } from 'vitest';
import {
  createBackgroundMessageListener,
  isExtensionPageSender,
} from '../src/background/message-router';
import { createSessionStore } from '../src/shared/db';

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
});
