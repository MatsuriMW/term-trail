import { defineBackground } from 'wxt/utils/define-background';
import {
  resolveTermWithRouter,
  testModelSlotConnection,
} from '../ai/router';
import { readAiSettings, toPublicAiPreferences } from '../ai/settings-store';
import {
  handleContextMenuDeepDive,
  registerDeepDiveContextMenu,
  requestTabSelectionContext,
} from '../background/context-menu';
import { createBackgroundMessageListener } from '../background/message-router';
import { registerPortHandlers } from '../background/port-handlers';
import { createChromeTabsOrchestratorApi } from '../background/tab-group-orchestrator';
import { TrailEngine } from '../background/trail-engine';
import { SETTINGS_KEY_SEARCH_SUFFIX } from '../shared/constants';
import { getDb, getSessionStore, readDbTableCounts } from '../shared/db';
import { normalizeSearchSuffix } from '../shared/interaction-prefs';
import type { SwToContentMessage, SwToPanelMessage } from '../shared/models';
import { isExcludedTrailUrl } from '../shared/privacy';

function broadcastMessage(msg: SwToPanelMessage): void {
  void chrome.runtime.sendMessage(msg).catch(() => {
    // Side Panel may be closed; ignore missing receiver errors.
  });
}

function relayToTab(tabId: number, msg: SwToContentMessage): void {
  void chrome.tabs.sendMessage(tabId, msg).catch(() => {
    // Tab may be restricted (chrome://, PDF, excluded host) without content script.
  });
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

  const { invokeWindowNano } = registerPortHandlers({ db, sessionStore });

  void db.open().catch(() => {});

  const getSearchSuffix = async (): Promise<string> => {
    const stored = await chrome.storage.local.get(SETTINGS_KEY_SEARCH_SUFFIX);
    return normalizeSearchSuffix(stored[SETTINGS_KEY_SEARCH_SUFFIX]);
  };

  const listener = createBackgroundMessageListener({
    sidePanelOpen: (options) => chrome.sidePanel.open(options),
    sessionStore,
    readDbCounts: () => readDbTableCounts(db),
    broadcastToPanels: broadcastMessage,
    db,
    tabsApi,
    engine,
    getPublicAiPrefs: async () => toPublicAiPreferences(await readAiSettings()),
    getSearchSuffix,
    testSlotConnection: (slot) => testModelSlotConnection(slot),
    invokeWindowNano,
    lookupTerm: (params) =>
      resolveTermWithRouter(params, {
        db,
        invokeWindowNano,
      }),
    toggleActiveTabHighlights: async (windowId) => {
      const query: chrome.tabs.QueryInfo =
        windowId !== undefined
          ? { active: true, windowId }
          : { active: true, currentWindow: true };
      const [activeTab] = await chrome.tabs.query(query);
      if (activeTab?.id !== undefined) {
        relayToTab(activeTab.id, { type: 'TOGGLE_HIGHLIGHTS' });
      }
    },
    broadcastToAllTabs: async (msg) => {
      const tabs = await chrome.tabs.query({});
      for (const tab of tabs) {
        if (tab.id !== undefined) {
          relayToTab(tab.id, msg);
        }
      }
    },
  });

  chrome.runtime.onMessage.addListener(listener);

  chrome.runtime.onInstalled.addListener(() => {
    if (chrome.contextMenus) {
      registerDeepDiveContextMenu(chrome.contextMenus);
    }
  });

  chrome.runtime.onStartup.addListener(() => {
    if (chrome.contextMenus) {
      registerDeepDiveContextMenu(chrome.contextMenus);
    }
  });

  chrome.contextMenus?.onClicked.addListener((info, tab) => {
    void handleContextMenuDeepDive(
      {
        db,
        sessionStore,
        tabsApi,
        engine,
        broadcastToPanels: broadcastMessage,
        invokeWindowNano,
        getSearchSuffix,
        requestSelectionContext: requestTabSelectionContext,
      },
      info,
      tab
        ? {
            id: tab.id,
            windowId: tab.windowId,
            index: tab.index,
            groupId: tab.groupId,
            pinned: tab.pinned,
            url: tab.url,
            title: tab.title,
            favIconUrl: tab.favIconUrl,
          }
        : undefined
    ).catch(() => {});
  });

  void chrome.sidePanel
    .setPanelBehavior({ openPanelOnActionClick: true })
    .catch(() => {});

  const sidePanelLifecycle = chrome.sidePanel as typeof chrome.sidePanel & {
    onOpened?: { addListener: (cb: () => void) => void };
    onClosed?: { addListener: (cb: () => void) => void };
  };
  if (typeof sidePanelLifecycle.onOpened?.addListener === 'function') {
    sidePanelLifecycle.onOpened.addListener(() => {
      broadcastMessage({ type: 'SIDE_PANEL_VISIBILITY', open: true });
    });
  }
  if (typeof sidePanelLifecycle.onClosed?.addListener === 'function') {
    sidePanelLifecycle.onClosed.addListener(() => {
      broadcastMessage({ type: 'SIDE_PANEL_VISIBILITY', open: false });
    });
  }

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
    void engine.handleBeforeNavigate({
      tabId: details.tabId,
      url: details.url,
      frameId: details.frameId,
    });
  });

  chrome.webNavigation.onCreatedNavigationTarget.addListener((details) => {
    void engine.handleCreatedNavigationTarget({
      sourceTabId: details.sourceTabId,
      tabId: details.tabId,
      url: details.url,
    });
  });

  chrome.webNavigation.onCommitted.addListener((details) => {
    if (details.frameId !== 0 || isExcludedTrailUrl(details.url)) {
      return;
    }
    void engine.handleNavigationCommitted({
      tabId: details.tabId,
      url: details.url,
      transitionType: details.transitionType,
      frameId: details.frameId,
    });
  });

  chrome.webNavigation.onHistoryStateUpdated.addListener((details) => {
    if (details.frameId !== 0 || isExcludedTrailUrl(details.url)) {
      return;
    }
    relayToTab(details.tabId, { type: 'SPA_NAVIGATED', url: details.url });
  });

  chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
    void engine.handleTabUpdated(
      tabId,
      {
        title: changeInfo.title,
        favIconUrl: changeInfo.favIconUrl,
        groupId: changeInfo.groupId,
      },
      {
        id: tab.id,
        windowId: tab.windowId,
        index: tab.index,
        groupId: tab.groupId,
        pinned: tab.pinned,
        url: tab.url,
        title: tab.title,
        favIconUrl: tab.favIconUrl,
      }
    );
  });

  chrome.tabs.onActivated.addListener(({ tabId, windowId }) => {
    void engine.handleTabActivated(tabId, windowId);
  });

  chrome.tabs.onRemoved.addListener((tabId) => {
    void engine.handleTabRemoved(tabId);
  });

  chrome.tabGroups.onCreated.addListener((group) => {
    void engine.handleTabGroupCreatedOrUpdated({
      id: group.id,
      windowId: group.windowId,
      title: group.title,
      shared: (group as chrome.tabGroups.TabGroup & { shared?: boolean }).shared,
    });
  });

  chrome.tabGroups.onUpdated.addListener((group) => {
    void engine.handleTabGroupCreatedOrUpdated({
      id: group.id,
      windowId: group.windowId,
      title: group.title,
      shared: (group as chrome.tabGroups.TabGroup & { shared?: boolean }).shared,
    });
  });

  chrome.tabGroups.onRemoved.addListener((group) => {
    void engine.handleTabGroupRemoved(group.id);
  });
});
