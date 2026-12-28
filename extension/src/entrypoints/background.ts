import { defineBackground } from 'wxt/utils/define-background';
import { getDb, getSessionStore, readDbTableCounts, type SessionStore } from '../shared/db';
import type { IncomingSwMessage, SwToContentMessage, SwToPanelMessage } from '../shared/models';

export interface BackgroundDeps {
  sidePanelOpen: (options: { windowId: number }) => Promise<void>;
  sessionStore: SessionStore;
  readDbCounts: typeof readDbTableCounts;
  broadcastToPanels?: (msg: SwToPanelMessage) => void;
}

function broadcastMessage(msg: SwToPanelMessage): void {
  void chrome.runtime.sendMessage(msg).catch(() => {});
}

function relayToTab(tabId: number, msg: SwToContentMessage): void {
  void chrome.tabs.sendMessage(tabId, msg).catch(() => {});
}

export function createBackgroundMessageListener(deps: BackgroundDeps) {
  return (
    rawMsg: unknown,
    sender: chrome.runtime.MessageSender,
    sendResponse: (response?: unknown) => void
  ): boolean => {
    const msg = rawMsg as IncomingSwMessage | undefined;
    if (!msg || typeof msg !== 'object' || typeof msg.type !== 'string') {
      return false;
    }

    if (msg.type === 'OPEN_SIDE_PANEL') {
      const windowId = sender.tab?.windowId;
      if (windowId !== undefined) {
        // Zero await before sidePanel.open() so Chrome preserves user gesture.
        void deps.sidePanelOpen({ windowId }).catch(() => {});
      }
      return false;
    }

    if (msg.type === 'M0_SESSION_GET') {
      void deps.sessionStore
        .read()
        .then((state) => sendResponse({ ok: true, state }))
        .catch((err: unknown) =>
          sendResponse({
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          })
        );
      return true;
    }

    if (msg.type === 'M0_SESSION_UPSERT') {
      void deps.sessionStore
        .update((draft) => {
          draft.tabToNode[msg.tabId] = { trailId: msg.trailId, nodeId: msg.nodeId };
          if (msg.groupId !== undefined) draft.groupToTrail[msg.groupId] = msg.trailId;
          draft.activeFocus = { tabId: msg.tabId, nodeId: msg.nodeId, enteredAt: Date.now() };
        })
        .then((state) => {
          deps.broadcastToPanels?.({ type: 'TRAIL_UPDATED', trailId: msg.trailId });
          sendResponse({ ok: true, state });
        })
        .catch((err: unknown) =>
          sendResponse({
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          })
        );
      return true;
    }

    if (msg.type === 'M0_DB_COUNTS') {
      void deps
        .readDbCounts()
        .then((counts) => sendResponse({ ok: true, counts }))
        .catch((err: unknown) =>
          sendResponse({
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          })
        );
      return true;
    }

    return false;
  };
}

export default defineBackground(() => {
  const sessionStore = getSessionStore();
  void getDb().open().catch(() => {});

  const listener = createBackgroundMessageListener({
    sidePanelOpen: (options) => chrome.sidePanel.open(options),
    sessionStore,
    readDbCounts: () => readDbTableCounts(getDb()),
    broadcastToPanels: broadcastMessage,
  });

  chrome.runtime.onMessage.addListener(listener);
  void chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});

  chrome.commands.onCommand.addListener((command, tab) => {
    if (command === 'toggle-side-panel' && tab?.windowId !== undefined) {
      void chrome.sidePanel.open({ windowId: tab.windowId }).catch(() => {});
      return;
    }
    if (command === 'toggle-term-highlights' && tab?.id !== undefined) {
      relayToTab(tab.id, { type: 'TOGGLE_HIGHLIGHTS' });
    }
  });

  chrome.tabs.onActivated.addListener(({ tabId }) => {
    void sessionStore.update((draft) => {
      const mapping = draft.tabToNode[tabId];
      draft.activeFocus = mapping
        ? { tabId, nodeId: mapping.nodeId, enteredAt: Date.now() }
        : undefined;
      broadcastMessage({ type: 'ACTIVE_TAB_CHANGED', tabId, nodeId: mapping?.nodeId });
    });
  });

  chrome.tabs.onRemoved.addListener((tabId) => {
    void sessionStore.update((draft) => {
      delete draft.tabToNode[tabId];
      if (draft.activeFocus?.tabId === tabId) draft.activeFocus = undefined;
      draft.pendingIntents = draft.pendingIntents.filter(
        (intent) => intent.sourceTabId !== tabId && intent.preboundTabId !== tabId
      );
    });
  });

  chrome.webNavigation.onHistoryStateUpdated.addListener((details) => {
    if (details.frameId !== 0) return;
    if (!details.url.startsWith('http://') && !details.url.startsWith('https://')) return;
    relayToTab(details.tabId, { type: 'SPA_NAVIGATED', url: details.url });
  });
});
