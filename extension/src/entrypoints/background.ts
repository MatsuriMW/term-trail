import { defineBackground } from 'wxt/utils/define-background';
import { resolveTermFromWikiMdn } from '../ai/providers/wiki-mdn';
import {
  createChromeTabsOrchestratorApi,
  openTermSearchInGroup,
  restoreOrFocusNode,
  type TabsOrchestratorApi,
} from '../background/tab-group-orchestrator';
import { TrailEngine } from '../background/trail-engine';
import {
  getDb,
  getSessionStore,
  readDbTableCounts,
  type SessionStore,
  type TermTrailDb,
} from '../shared/db';
import type {
  ExplanationDepth,
  IncomingSwMessage,
  SwToContentMessage,
  SwToPanelMessage,
  TermLookupResult,
} from '../shared/models';
import { isIgnoredInternalUrl } from '../shared/url-utils';

export interface BackgroundDeps {
  sidePanelOpen: (options: { windowId: number }) => Promise<void>;
  sessionStore: SessionStore;
  readDbCounts: typeof readDbTableCounts;
  broadcastToPanels?: (msg: SwToPanelMessage) => void;
  db?: TermTrailDb;
  tabsApi?: TabsOrchestratorApi;
  engine?: TrailEngine;
  lookupTerm?: (params: {
    term: string;
    contextSnippet: string;
    url: string;
    depth?: ExplanationDepth;
  }) => Promise<TermLookupResult>;
  toggleActiveTabHighlights?: () => Promise<void>;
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

    if (msg.type === 'TERM_LOOKUP_REQUEST' && deps.lookupTerm) {
      void deps
        .lookupTerm({
          term: msg.term,
          contextSnippet: msg.contextSnippet,
          url: msg.url,
          depth: msg.explanationDepth,
        })
        .then((result) => sendResponse({ ok: true, result }))
        .catch((err: unknown) =>
          sendResponse({
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          })
        );
      return true;
    }

    if (msg.type === 'TERM_SEARCH_OPEN' && deps.engine && deps.db && deps.tabsApi) {
      const sourceTab = sender.tab;
      if (!sourceTab?.id || sourceTab.windowId === undefined) {
        sendResponse({ ok: false, error: 'Missing sender tab context' });
        return false;
      }
      void openTermSearchInGroup(
        {
          db: deps.db,
          sessionStore: deps.sessionStore,
          api: deps.tabsApi,
          ensureTrailForSourceTab: (tab, url, title, fallbackTerm, options) =>
            deps.engine!.ensureTrailForSourceTab(tab, url, title, fallbackTerm, options),
          broadcastTrailUpdated: (trailId) =>
            deps.broadcastToPanels?.({ type: 'TRAIL_UPDATED', trailId }),
        },
        {
          sourceTab: {
            id: sourceTab.id,
            windowId: sourceTab.windowId,
            index: sourceTab.index,
            groupId: sourceTab.groupId,
            pinned: sourceTab.pinned,
            url: sourceTab.url,
            title: sourceTab.title,
            favIconUrl: sourceTab.favIconUrl,
          },
          sourceUrl: msg.sourceUrl,
          sourceTitle: msg.sourceTitle,
          term: msg.term,
          contextSnippet: msg.contextSnippet,
          mode: msg.mode,
          targetUrl: msg.targetUrl,
          anchorScopeId: msg.anchorScopeId,
          isMultiTopicFeed: msg.isMultiTopicFeed,
        }
      )
        .then((newTab) => sendResponse({ ok: true, tabId: newTab.id }))
        .catch((err: unknown) =>
          sendResponse({
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          })
        );
      return true;
    }

    if (msg.type === 'TERM_NOTE_SAVE' && deps.engine) {
      const sourceTab = sender.tab;
      if (!sourceTab?.id || sourceTab.windowId === undefined) {
        sendResponse({ ok: false, error: 'Missing sender tab context' });
        return false;
      }
      void deps.engine
        .saveTermNote(
          {
            id: sourceTab.id,
            windowId: sourceTab.windowId,
            index: sourceTab.index,
            groupId: sourceTab.groupId,
            pinned: sourceTab.pinned,
            url: sourceTab.url,
            title: sourceTab.title,
            favIconUrl: sourceTab.favIconUrl,
          },
          {
            term: msg.term,
            contextSnippet: msg.contextSnippet,
            explanation: msg.explanation,
            url: msg.url,
            title: msg.title,
            anchorScopeId: msg.anchorScopeId,
            isMultiTopicFeed: msg.isMultiTopicFeed,
          }
        )
        .then(() => sendResponse({ ok: true }))
        .catch((err: unknown) =>
          sendResponse({
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          })
        );
      return true;
    }

    if (msg.type === 'LINK_CLICK_INTENT' && deps.engine) {
      const sourceTabId = sender.tab?.id;
      if (sourceTabId === undefined) return false;
      void deps.engine.recordLinkClickIntent(sourceTabId, {
        href: msg.href,
        anchorText: msg.anchorText,
        contextSnippet: msg.contextSnippet,
        anchorScopeId: msg.anchorScopeId,
        isMultiTopicFeed: msg.isMultiTopicFeed,
      });
      return false;
    }

    if (msg.type === 'PANEL_FOCUS_OR_RESTORE_NODE' && deps.db && deps.tabsApi) {
      void restoreOrFocusNode(
        {
          db: deps.db,
          sessionStore: deps.sessionStore,
          api: deps.tabsApi,
          broadcastTrailUpdated: (trailId) =>
            deps.broadcastToPanels?.({ type: 'TRAIL_UPDATED', trailId }),
        },
        msg.trailId,
        msg.nodeId
      )
        .then((tab) => sendResponse({ ok: Boolean(tab), tabId: tab?.id }))
        .catch((err: unknown) =>
          sendResponse({
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          })
        );
      return true;
    }

    if (msg.type === 'PANEL_ADD_TAKEAWAY' && deps.engine) {
      void deps.engine
        .addTakeaway(msg.trailId, msg.nodeId, msg.text)
        .then(() => sendResponse({ ok: true }))
        .catch((err: unknown) =>
          sendResponse({
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          })
        );
      return true;
    }

    if (msg.type === 'PANEL_RENAME_TRAIL' && deps.engine) {
      void deps.engine
        .renameTrail(msg.trailId, msg.title)
        .then(() => sendResponse({ ok: true }))
        .catch((err: unknown) =>
          sendResponse({
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          })
        );
      return true;
    }

    if (msg.type === 'PANEL_TOGGLE_HIGHLIGHTS' && deps.toggleActiveTabHighlights) {
      void deps
        .toggleActiveTabHighlights()
        .then(() => sendResponse({ ok: true }))
        .catch((err: unknown) =>
          sendResponse({
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          })
        );
      return true;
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
  const db = getDb();
  const sessionStore = getSessionStore();
  const tabsApi = createChromeTabsOrchestratorApi();
  const engine = new TrailEngine({
    db,
    sessionStore,
    api: tabsApi,
    broadcastToPanels: broadcastMessage,
  });

  void db.open().catch(() => {});

  chrome.runtime.onMessage.addListener(
    createBackgroundMessageListener({
      sidePanelOpen: (options) => chrome.sidePanel.open(options),
      sessionStore,
      readDbCounts: () => readDbTableCounts(db),
      broadcastToPanels: broadcastMessage,
      db,
      tabsApi,
      engine,
      lookupTerm: (params) => resolveTermFromWikiMdn(params, { db }),
      toggleActiveTabHighlights: async () => {
        const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
        if (activeTab?.id !== undefined) relayToTab(activeTab.id, { type: 'TOGGLE_HIGHLIGHTS' });
      },
    })
  );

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

  chrome.webNavigation.onBeforeNavigate.addListener((details) => {
    void engine.handleBeforeNavigate(details);
  });

  chrome.webNavigation.onCreatedNavigationTarget.addListener((details) => {
    void engine.handleCreatedNavigationTarget({
      sourceTabId: details.sourceTabId,
      tabId: details.tabId,
      url: details.url,
    });
  });

  chrome.webNavigation.onCommitted.addListener((details) => {
    if (details.frameId !== 0 || isIgnoredInternalUrl(details.url)) return;
    void engine.handleNavigationCommitted({
      tabId: details.tabId,
      url: details.url,
      transitionType: details.transitionType,
      frameId: details.frameId,
    });
  });

  chrome.webNavigation.onHistoryStateUpdated.addListener((details) => {
    if (details.frameId !== 0 || isIgnoredInternalUrl(details.url)) return;
    relayToTab(details.tabId, { type: 'SPA_NAVIGATED', url: details.url });
  });

  chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
    void engine.handleTabUpdated(tabId, changeInfo, tab);
  });

  chrome.tabs.onActivated.addListener(({ tabId }) => {
    void engine.handleTabActivated(tabId);
  });

  chrome.tabs.onRemoved.addListener((tabId) => {
    void engine.handleTabRemoved(tabId);
  });

  chrome.tabGroups.onRemoved.addListener((group) => {
    void engine.handleTabGroupRemoved(group.id);
  });
});
