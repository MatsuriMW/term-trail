import { describe, expect, it, vi } from 'vitest';
import { createBackgroundMessageListener } from '../src/entrypoints/background';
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

  it('persists and retrieves session hot state via M0_SESSION_UPSERT and M0_SESSION_GET', async () => {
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
          type: 'M0_SESSION_UPSERT',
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
        { type: 'M0_SESSION_GET' },
        {} as chrome.runtime.MessageSender,
        (resp) => resolve(resp as never)
      );
    });

    expect(readResponse.ok).toBe(true);
    expect(readResponse.state.groupToTrail[9]).toBe('trail-1');
  });
});
