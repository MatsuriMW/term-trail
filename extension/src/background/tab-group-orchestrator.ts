import type { SessionStore, TermTrailDb } from '../shared/db';
import type { ThoughtTrail, TrailNode } from '../shared/models';

export interface TabLike {
  id?: number;
  windowId: number;
  index: number;
  groupId: number;
  pinned?: boolean;
  url?: string;
  title?: string;
  favIconUrl?: string;
}

export interface TabGroupLike {
  id: number;
  windowId: number;
  title?: string;
  color: chrome.tabGroups.TabGroup['color'];
  shared?: boolean;
}

export interface TabsOrchestratorApi {
  createTab(options: chrome.tabs.CreateProperties): Promise<TabLike>;
  getTab(tabId: number): Promise<TabLike>;
  updateTab(
    tabId: number,
    options: chrome.tabs.UpdateProperties
  ): Promise<TabLike | undefined>;
  queryTabs?(queryInfo: chrome.tabs.QueryInfo): Promise<TabLike[]>;
  groupTabs(options: chrome.tabs.GroupOptions): Promise<number>;
  getTabGroup(groupId: number): Promise<TabGroupLike>;
  updateTabGroup(
    groupId: number,
    options: chrome.tabGroups.UpdateProperties
  ): Promise<TabGroupLike | undefined>;
  focusWindow(windowId: number): Promise<void>;
  searchQuery(options: { text: string; tabId: number }): Promise<void>;
  sleep(ms: number): Promise<void>;
}

export function createChromeTabsOrchestratorApi(): TabsOrchestratorApi {
  return {
    createTab: (options) => chrome.tabs.create(options),
    getTab: (tabId) => chrome.tabs.get(tabId),
    updateTab: (tabId, options) => chrome.tabs.update(tabId, options),
    queryTabs: (queryInfo) => chrome.tabs.query(queryInfo),
    groupTabs: (options) => chrome.tabs.group(options),
    getTabGroup: (groupId) => chrome.tabGroups.get(groupId),
    updateTabGroup: (groupId, options) => chrome.tabGroups.update(groupId, options),
    focusWindow: async (windowId) => {
      await chrome.windows.update(windowId, { focused: true });
    },
    searchQuery: (options) => chrome.search.query(options),
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  };
}

export async function safeGroupTabs(
  api: Pick<TabsOrchestratorApi, 'groupTabs' | 'sleep'>,
  options: chrome.tabs.GroupOptions,
  retries = 4
): Promise<number> {
  for (let i = 0; i <= retries; i++) {
    try {
      return await api.groupTabs(options);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes('Tabs cannot be edited right now') && i < retries) {
        await api.sleep(150 * (i + 1));
        continue;
      }
      throw err;
    }
  }
  throw new Error('Failed to group tabs after retries');
}

export interface OrchestratorDeps {
  db: TermTrailDb;
  sessionStore: SessionStore;
  api: TabsOrchestratorApi;
  ensureTrailForSourceTab: (
    tab: TabLike,
    sourceUrl: string,
    sourceTitle: string,
    fallbackTerm?: string,
    options?: { anchorScopeId?: string; isMultiTopicFeed?: boolean }
  ) => Promise<{ trail: ThoughtTrail; node: TrailNode }>;
  broadcastTrailUpdated: (trailId: string) => void;
  now?: () => number;
}

async function resolveAliveGroupInWindow(
  api: TabsOrchestratorApi,
  groupId: number | undefined,
  windowId: number
): Promise<TabGroupLike | undefined> {
  if (groupId === undefined || groupId < 0) {
    return undefined;
  }
  try {
    const group = await api.getTabGroup(groupId);
    if (group.windowId !== windowId) {
      return undefined;
    }
    return group;
  } catch {
    return undefined;
  }
}

export async function openTermSearchInGroup(
  deps: OrchestratorDeps,
  params: {
    sourceTab: TabLike;
    sourceUrl: string;
    sourceTitle: string;
    term: string;
    searchQuery?: string;
    groupTitle?: string;
    contextSnippet: string;
    mode: 'search' | 'direct_ref';
    targetUrl?: string;
    anchorScopeId?: string;
    isMultiTopicFeed?: boolean;
  }
): Promise<TabLike> {
  const {
    sourceTab,
    sourceUrl,
    sourceTitle,
    term,
    searchQuery,
    groupTitle,
    contextSnippet,
    mode,
    targetUrl,
    anchorScopeId,
    isMultiTopicFeed,
  } = params;
  const sourceTabId = sourceTab.id;
  if (sourceTabId === undefined) {
    throw new Error('Source tab is missing id');
  }

  const nowMs = (deps.now ?? Date.now)();
  const effectiveQuery = searchQuery?.trim() || term;
  const { trail, node: sourceNode } = await deps.ensureTrailForSourceTab(
    sourceTab,
    sourceUrl,
    sourceTitle,
    groupTitle?.trim() || term,
    { anchorScopeId, isMultiTopicFeed }
  );

  // 1. Open about:blank first for search (never chrome://newtab) to get a deterministic newTab.id.
  const initialUrl =
    mode === 'direct_ref' && targetUrl ? targetUrl : 'about:blank';
  const newTab = await deps.api.createTab({
    url: initialUrl,
    windowId: sourceTab.windowId,
    index: sourceTab.index + 1,
    openerTabId: sourceTabId,
    active: true,
  });
  const newTabId = newTab.id;
  if (newTabId === undefined) {
    throw new Error('Created tab is missing id');
  }

  // 2. Bind or create Tab Group (never include pinned source tabs or multi-topic feeds).
  const excludeSource = Boolean(sourceTab.pinned || isMultiTopicFeed);
  const aliveGroup = await resolveAliveGroupInWindow(
    deps.api,
    trail.activeGroupId,
    sourceTab.windowId
  );

  let groupId: number;
  if (aliveGroup && (excludeSource || sourceTab.groupId === aliveGroup.id)) {
    groupId = await safeGroupTabs(deps.api, {
      groupId: aliveGroup.id,
      tabIds: [newTabId],
    });
  } else {
    const tabIds: [number, ...number[]] = excludeSource
      ? [newTabId]
      : [sourceTabId, newTabId];
    groupId = await safeGroupTabs(deps.api, {
      tabIds,
      createProperties: { windowId: sourceTab.windowId },
    });
    await deps.api.updateTabGroup(groupId, {
      title: Array.from(trail.title).slice(0, 18).join(''),
      color: trail.color,
    });
  }

  await deps.db.trails.update(trail.id, {
    activeGroupId: groupId,
    updatedAt: nowMs,
  });

  // 3. Register prebound PendingIntent before firing search.query({ text, tabId }).
  await deps.sessionStore.update((draft) => {
    draft.groupToTrail[groupId] = trail.id;
    draft.pendingIntents = draft.pendingIntents.filter(
      (intent) => intent.expiresAt > nowMs && intent.preboundTabId !== newTabId
    );
    draft.pendingIntents.push({
      id: crypto.randomUUID(),
      sourceTabId,
      sourceNodeId: sourceNode.id,
      trailId: trail.id,
      trigger: mode === 'direct_ref' ? 'term_ref' : 'term_search',
      expectedUrl: mode === 'direct_ref' ? targetUrl : undefined,
      preboundTabId: newTabId,
      term,
      searchQuery: mode === 'search' ? effectiveQuery : undefined,
      contextSnippet,
      createdAt: nowMs,
      expiresAt: nowMs + 10_000,
    });
  });

  if (mode === 'search') {
    // Strictly pass tabId only (never disposition, which is mutually exclusive with tabId).
    await deps.api.searchQuery({ text: effectiveQuery, tabId: newTabId });
  }

  deps.broadcastTrailUpdated(trail.id);
  return newTab;
}

export async function restoreOrFocusNode(
  deps: Pick<
    OrchestratorDeps,
    'db' | 'sessionStore' | 'api' | 'broadcastTrailUpdated' | 'now'
  >,
  trailId: string,
  nodeId: string,
  preferredWindowId?: number
): Promise<TabLike | null> {
  const trail = await deps.db.trails.get(trailId);
  const node = await deps.db.nodes.get(nodeId);
  if (!trail || !node) {
    return null;
  }

  if (node.tabId !== undefined) {
    try {
      const existingTab = await deps.api.getTab(node.tabId);
      await deps.api.focusWindow(existingTab.windowId);
      await deps.api.updateTab(node.tabId, { active: true });
      return existingTab;
    } catch {
      // Tab was closed outside our listener; fall through to restore.
    }
  }

  const nowMs = (deps.now ?? Date.now)();
  const createProps: chrome.tabs.CreateProperties = {
    url: node.url,
    active: true,
  };
  if (preferredWindowId !== undefined) {
    createProps.windowId = preferredWindowId;
  }
  const restoredTab = await deps.api.createTab(createProps);
  const restoredTabId = restoredTab.id;
  if (restoredTabId === undefined) {
    return null;
  }

  const aliveGroup = await resolveAliveGroupInWindow(
    deps.api,
    trail.activeGroupId,
    restoredTab.windowId
  );

  let groupId: number;
  if (aliveGroup) {
    groupId = await safeGroupTabs(deps.api, {
      groupId: aliveGroup.id,
      tabIds: [restoredTabId],
    });
  } else {
    groupId = await safeGroupTabs(deps.api, {
      tabIds: [restoredTabId],
      createProperties: { windowId: restoredTab.windowId },
    });
    await deps.api.updateTabGroup(groupId, {
      title: Array.from(trail.title).slice(0, 18).join(''),
      color: trail.color,
    });
  }

  await deps.db.trails.update(trail.id, {
    activeGroupId: groupId,
    updatedAt: nowMs,
  });
  await deps.db.nodes.update(node.id, {
    tabId: restoredTabId,
    lastActiveAt: nowMs,
  });

  await deps.sessionStore.update((draft) => {
    draft.tabToNode[restoredTabId] = { trailId: trail.id, nodeId: node.id };
    draft.groupToTrail[groupId] = trail.id;
    draft.activeFocusByWindow = draft.activeFocusByWindow ?? {};
    draft.activeFocusByWindow[restoredTab.windowId] = {
      tabId: restoredTabId,
      nodeId: node.id,
      enteredAt: nowMs,
    };
    draft.activeFocus = {
      tabId: restoredTabId,
      nodeId: node.id,
      enteredAt: nowMs,
    };
  });

  deps.broadcastTrailUpdated(trail.id);
  return restoredTab;
}
