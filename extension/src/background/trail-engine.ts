import { hashText } from '../ai/providers/wiki-mdn';
import type { SessionStore, TermTrailDb } from '../shared/db';
import type {
  PendingIntent,
  SwToPanelMessage,
  TermEngine,
  TermLookup,
  TermSource,
  TextQuoteSelector,
  ThoughtTrail,
  TrailEdge,
  TrailNode,
  TriggerKind,
} from '../shared/models';
import { isExcludedTrailUrl } from '../shared/privacy';
import {
  deriveTrailTitle,
  detectSearchHub,
  isIgnoredInternalUrl,
  isRedirectShortenerUrl,
  normalizeUrl,
  pickNextGroupColor,
} from '../shared/url-utils';
import { safeGroupTabs, type TabLike, type TabsOrchestratorApi } from './tab-group-orchestrator';

const LINK_INTENT_TTL_MS = 4000;

const DETACH_TRANSITION_TYPES = new Set([
  'typed',
  'auto_bookmark',
  'start_page',
  'generated',
  'keyword',
  'keyword_generated',
  'auto_toplevel',
]);

export interface TrailEngineDeps {
  db: TermTrailDb;
  sessionStore: SessionStore;
  api: TabsOrchestratorApi;
  broadcastToPanels: (msg: SwToPanelMessage) => void;
  now?: () => number;
}

function setActiveFocus(
  draft: {
    activeFocus?: { tabId: number; nodeId: string; enteredAt: number };
    activeFocusByWindow?: Record<
      number,
      { tabId: number; nodeId: string; enteredAt: number }
    >;
  },
  windowId: number | undefined,
  tabId: number,
  nodeId: string,
  enteredAt: number
): void {
  const entry = { tabId, nodeId, enteredAt };
  draft.activeFocus = entry;
  if (windowId !== undefined) {
    draft.activeFocusByWindow = draft.activeFocusByWindow ?? {};
    draft.activeFocusByWindow[windowId] = entry;
  }
}

export class TrailEngine {
  private readonly db: TermTrailDb;
  private readonly sessionStore: SessionStore;
  private readonly api: TabsOrchestratorApi;
  private readonly broadcastToPanels: (msg: SwToPanelMessage) => void;
  private readonly now: () => number;

  constructor(deps: TrailEngineDeps) {
    this.db = deps.db;
    this.sessionStore = deps.sessionStore;
    this.api = deps.api;
    this.broadcastToPanels = deps.broadcastToPanels;
    this.now = deps.now ?? Date.now;
  }

  private async flushActiveFocusDwell(
    expectedTabId?: number,
    windowId?: number
  ): Promise<void> {
    const nowMs = this.now();
    const dwellTargets: Array<{ nodeId: string; elapsed: number }> = [];

    await this.sessionStore.update((draft) => {
      draft.activeFocusByWindow = draft.activeFocusByWindow ?? {};

      let flushedTabId: number | undefined;
      if (windowId !== undefined) {
        const winFocus = draft.activeFocusByWindow[windowId];
        if (winFocus && (expectedTabId === undefined || winFocus.tabId === expectedTabId)) {
          const elapsed = Math.max(0, nowMs - winFocus.enteredAt);
          if (elapsed > 0) dwellTargets.push({ nodeId: winFocus.nodeId, elapsed });
          flushedTabId = winFocus.tabId;
          delete draft.activeFocusByWindow[windowId];
        }
      } else if (expectedTabId !== undefined) {
        for (const [winKey, winFocus] of Object.entries(draft.activeFocusByWindow)) {
          if (winFocus.tabId !== expectedTabId) continue;
          const elapsed = Math.max(0, nowMs - winFocus.enteredAt);
          if (elapsed > 0) dwellTargets.push({ nodeId: winFocus.nodeId, elapsed });
          flushedTabId = winFocus.tabId;
          delete draft.activeFocusByWindow[Number(winKey)];
        }
      } else {
        for (const [winKey, winFocus] of Object.entries(draft.activeFocusByWindow)) {
          const elapsed = Math.max(0, nowMs - winFocus.enteredAt);
          if (elapsed > 0) dwellTargets.push({ nodeId: winFocus.nodeId, elapsed });
          delete draft.activeFocusByWindow[Number(winKey)];
        }
      }

      const legacy = draft.activeFocus;
      if (legacy) {
        const shouldFlushLegacy =
          windowId === undefined
            ? expectedTabId === undefined || legacy.tabId === expectedTabId
            : flushedTabId !== undefined && legacy.tabId === flushedTabId;
        if (shouldFlushLegacy) {
          if (dwellTargets.length === 0) {
            const elapsed = Math.max(0, nowMs - legacy.enteredAt);
            if (elapsed > 0) dwellTargets.push({ nodeId: legacy.nodeId, elapsed });
          }
          draft.activeFocus = undefined;
        }
      }
    });

    for (const target of dwellTargets) {
      const node = await this.db.nodes.get(target.nodeId);
      if (node) {
        await this.db.nodes.update(target.nodeId, {
          dwellMs: node.dwellMs + target.elapsed,
          lastActiveAt: nowMs,
        });
      }
    }
  }

  private async createEdgeIfMissing(params: {
    trailId: string;
    fromNodeId: string;
    toNodeId: string;
    trigger: TriggerKind;
    term?: string;
    contextSnippet?: string;
    searchQuery?: string;
  }): Promise<TrailEdge | null> {
    if (params.fromNodeId === params.toNodeId) {
      return null;
    }

    const existing = await this.db.edges
      .where('[trailId+fromNodeId]')
      .equals([params.trailId, params.fromNodeId])
      .toArray();
    const duplicate = existing.find(
      (edge) =>
        edge.toNodeId === params.toNodeId &&
        edge.trigger === params.trigger &&
        (edge.term ?? '') === (params.term ?? '')
    );
    if (duplicate) {
      return duplicate;
    }

    const edge: TrailEdge = {
      id: crypto.randomUUID(),
      trailId: params.trailId,
      fromNodeId: params.fromNodeId,
      toNodeId: params.toNodeId,
      trigger: params.trigger,
      term: params.term,
      contextSnippet: params.contextSnippet,
      searchQuery: params.searchQuery,
      createdAt: this.now(),
    };
    await this.db.edges.put(edge);
    return edge;
  }

  async ensureTrailForSourceTab(
    tab: TabLike,
    sourceUrl: string,
    sourceTitle: string,
    fallbackTerm?: string,
    options?: { anchorScopeId?: string; isMultiTopicFeed?: boolean }
  ): Promise<{ trail: ThoughtTrail; node: TrailNode }> {
    const tabId = tab.id;
    if (tabId === undefined) {
      throw new Error('Tab id is required to ensure trail');
    }
    if (isExcludedTrailUrl(sourceUrl)) {
      throw new Error('Excluded URL cannot be added to a trail');
    }

    const isMultiTopic = Boolean(options?.isMultiTopicFeed && options?.anchorScopeId);
    const scopeId = options?.anchorScopeId;
    const session = await this.sessionStore.read();

    if (isMultiTopic && scopeId) {
      const scoped = session.scopeToTrail?.[scopeId];
      if (scoped) {
        const [trail, node] = await Promise.all([
          this.db.trails.get(scoped.trailId),
          this.db.nodes.get(scoped.nodeId),
        ]);
        if (trail && node) {
          return { trail, node };
        }
      }
      const existingNode = await this.db.nodes
        .where('anchorScopeId')
        .equals(scopeId)
        .first();
      if (existingNode) {
        const existingTrail = await this.db.trails.get(existingNode.trailId);
        if (existingTrail) {
          await this.sessionStore.update((draft) => {
            draft.scopeToTrail = draft.scopeToTrail ?? {};
            draft.scopeToTrail[scopeId] = {
              trailId: existingTrail.id,
              nodeId: existingNode.id,
            };
          });
          return { trail: existingTrail, node: existingNode };
        }
      }
    } else {
      const mapped = session.tabToNode[tabId];
      if (mapped) {
        const [trail, node] = await Promise.all([
          this.db.trails.get(mapped.trailId),
          this.db.nodes.get(mapped.nodeId),
        ]);
        if (trail && node) {
          return { trail, node };
        }
      }
    }

    const nowMs = this.now();
    const activeTrails = await this.db.trails
      .where('status')
      .equals('active')
      .toArray();
    const color = pickNextGroupColor(activeTrails.map((t) => t.color));
    const url = sourceUrl || tab.url || '';
    const normalized = normalizeUrl(url);
    const searchInfo = detectSearchHub(url);
    const trailId = crypto.randomUUID();
    const nodeId = crypto.randomUUID();

    const trail: ThoughtTrail = {
      id: trailId,
      title: deriveTrailTitle(sourceTitle || tab.title || '', fallbackTerm),
      rootNodeId: nodeId,
      activeGroupId:
        !isMultiTopic && tab.groupId >= 0 ? tab.groupId : undefined,
      color,
      status: 'active',
      createdAt: nowMs,
      updatedAt: nowMs,
    };

    const node: TrailNode = {
      id: nodeId,
      trailId,
      url,
      normalizedUrl: normalized,
      title: sourceTitle || tab.title || url,
      favicon: tab.favIconUrl,
      // Multi-topic feed tab (e.g. x.com/home) hosts multiple independent trails, so never bind tabId exclusively.
      tabId: isMultiTopic ? undefined : tabId,
      dwellMs: 0,
      isSearchHub: searchInfo.isSearchHub,
      lookups: [],
      keyTakeaways: [],
      anchorScopeId: scopeId,
      createdAt: nowMs,
      lastActiveAt: nowMs,
    };

    await this.db.transaction('rw', this.db.trails, this.db.nodes, async () => {
      await this.db.trails.put(trail);
      await this.db.nodes.put(node);
    });

    await this.sessionStore.update((draft) => {
      if (isMultiTopic && scopeId) {
        draft.scopeToTrail = draft.scopeToTrail ?? {};
        draft.scopeToTrail[scopeId] = { trailId, nodeId };
      } else {
        draft.tabToNode[tabId] = { trailId, nodeId };
        if (trail.activeGroupId !== undefined) {
          draft.groupToTrail[trail.activeGroupId] = trailId;
        }
        setActiveFocus(draft, tab.windowId, tabId, nodeId, nowMs);
      }
    });

    this.broadcastToPanels({ type: 'TRAIL_UPDATED', trailId });
    return { trail, node };
  }

  async recordLinkClickIntent(
    sourceTabId: number,
    payload: {
      href: string;
      anchorText: string;
      contextSnippet: string;
      anchorScopeId?: string;
      isMultiTopicFeed?: boolean;
    }
  ): Promise<PendingIntent | null> {
    if (isExcludedTrailUrl(payload.href)) {
      return null;
    }

    const nowMs = this.now();
    let recorded: PendingIntent | null = null;
    let needsDbFallback = false;

    await this.sessionStore.update((draft) => {
      draft.pendingIntents = draft.pendingIntents.filter(
        (intent) => intent.expiresAt > nowMs
      );
      const source =
        payload.isMultiTopicFeed && payload.anchorScopeId
          ? draft.scopeToTrail?.[payload.anchorScopeId]
          : draft.tabToNode[sourceTabId];
      if (!source) {
        if (payload.isMultiTopicFeed && payload.anchorScopeId) {
          needsDbFallback = true;
        }
        return;
      }
      const intent: PendingIntent = {
        id: crypto.randomUUID(),
        sourceTabId,
        sourceNodeId: source.nodeId,
        trailId: source.trailId,
        trigger: 'hyperlink',
        expectedUrl: payload.href,
        term: payload.anchorText.trim().slice(0, 60) || undefined,
        contextSnippet: payload.contextSnippet.trim().slice(0, 200) || undefined,
        createdAt: nowMs,
        expiresAt: nowMs + LINK_INTENT_TTL_MS,
      };
      draft.pendingIntents.push(intent);
      recorded = intent;
    });

    if (!recorded && needsDbFallback && payload.anchorScopeId) {
      const node = await this.db.nodes
        .where('anchorScopeId')
        .equals(payload.anchorScopeId)
        .first();
      if (node) {
        await this.sessionStore.update((draft) => {
          draft.scopeToTrail = draft.scopeToTrail ?? {};
          draft.scopeToTrail[payload.anchorScopeId!] = {
            trailId: node.trailId,
            nodeId: node.id,
          };
          const intent: PendingIntent = {
            id: crypto.randomUUID(),
            sourceTabId,
            sourceNodeId: node.id,
            trailId: node.trailId,
            trigger: 'hyperlink',
            expectedUrl: payload.href,
            term: payload.anchorText.trim().slice(0, 60) || undefined,
            contextSnippet: payload.contextSnippet.trim().slice(0, 200) || undefined,
            createdAt: nowMs,
            expiresAt: nowMs + LINK_INTENT_TTL_MS,
          };
          draft.pendingIntents.push(intent);
          recorded = intent;
        });
      }
    }

    return recorded;
  }

  async handleBeforeNavigate(params: {
    tabId: number;
    url: string;
    frameId: number;
  }): Promise<void> {
    if (params.frameId !== 0 || !isRedirectShortenerUrl(params.url)) {
      return;
    }

    const nowMs = this.now();
    await this.sessionStore.update((draft) => {
      draft.pendingRedirects = draft.pendingRedirects ?? {};
      draft.pendingRedirects[params.tabId] = {
        shortUrl: params.url,
        startedAt: nowMs,
      };
      // Extend active intents tied to this tab so slow 302 hops do not expire prematurely.
      for (const intent of draft.pendingIntents) {
        if (
          intent.preboundTabId === params.tabId ||
          intent.sourceTabId === params.tabId
        ) {
          intent.expiresAt = Math.max(intent.expiresAt, nowMs + 12_000);
        }
      }
    });
  }

  async handleCreatedNavigationTarget(params: {
    sourceTabId: number;
    tabId: number;
    url?: string;
  }): Promise<void> {
    const { sourceTabId, tabId, url } = params;
    const nowMs = this.now();
    let targetTrailId: string | undefined;

    await this.sessionStore.update((draft) => {
      draft.pendingIntents = draft.pendingIntents.filter(
        (intent) => intent.expiresAt > nowMs
      );
      const expectedNormalized =
        url && !isExcludedTrailUrl(url) && !isRedirectShortenerUrl(url)
          ? normalizeUrl(url)
          : undefined;

      // Match the most recent unbound hyperlink intent from this source tab (even on multi-topic feeds).
      const matchIndex = [...draft.pendingIntents]
        .reverse()
        .findIndex(
          (intent) =>
            intent.sourceTabId === sourceTabId &&
            intent.preboundTabId === undefined &&
            (!expectedNormalized ||
              !intent.expectedUrl ||
              normalizeUrl(intent.expectedUrl) === expectedNormalized)
        );

      if (matchIndex >= 0) {
        const realIdx = draft.pendingIntents.length - 1 - matchIndex;
        const matched = draft.pendingIntents[realIdx];
        if (matched) {
          matched.preboundTabId = tabId;
          matched.expiresAt = nowMs + 10_000;
          targetTrailId = matched.trailId;
          return;
        }
      }

      const source = draft.tabToNode[sourceTabId];
      if (!source) return;

      targetTrailId = source.trailId;
      draft.pendingIntents.push({
        id: crypto.randomUUID(),
        sourceTabId,
        sourceNodeId: source.nodeId,
        trailId: source.trailId,
        trigger: 'hyperlink',
        expectedUrl: url && !isExcludedTrailUrl(url) ? url : undefined,
        preboundTabId: tabId,
        createdAt: nowMs,
        expiresAt: nowMs + 10_000,
      });
    });

    if (!targetTrailId) return;

    const trail = await this.db.trails.get(targetTrailId);
    if (trail?.activeGroupId === undefined || trail.activeGroupId < 0) return;

    try {
      const [sourceTab, targetTab] = await Promise.all([
        this.api.getTab(sourceTabId),
        this.api.getTab(tabId),
      ]);
      if (sourceTab.windowId !== targetTab.windowId) return;
      const group = await this.api.getTabGroup(trail.activeGroupId);
      if (group.windowId !== targetTab.windowId) return;
      await safeGroupTabs(this.api, {
        groupId: group.id,
        tabIds: [tabId],
      });
    } catch {
      // Ignore if tab/group closed or ungrouped concurrently.
    }
  }

  async handleNavigationCommitted(params: {
    tabId: number;
    url: string;
    transitionType: string;
    frameId: number;
    title?: string;
  }): Promise<TrailNode | null> {
    const { tabId, url, transitionType, frameId, title } = params;
    // Never create ghost nodes for subframes, excluded/internal URLs, or t.co redirect hops.
    if (frameId !== 0 || isIgnoredInternalUrl(url)) {
      return null;
    }
    if (isRedirectShortenerUrl(url)) {
      await this.handleBeforeNavigate({ tabId, url, frameId });
      return null;
    }
    if (isExcludedTrailUrl(url)) {
      return null;
    }

    const nowMs = this.now();
    const normalized = normalizeUrl(url);
    const searchInfo = detectSearchHub(url);

    let preboundIntent: PendingIntent | undefined;
    let sourceIntent: PendingIntent | undefined;
    let currentMapping: { trailId: string; nodeId: string } | undefined;

    await this.sessionStore.update((draft) => {
      draft.pendingIntents = draft.pendingIntents.filter(
        (intent) => intent.expiresAt > nowMs
      );
      const hadRedirect = Boolean(draft.pendingRedirects?.[tabId]);
      if (draft.pendingRedirects && hadRedirect) {
        delete draft.pendingRedirects[tabId];
      }

      const preIdx = draft.pendingIntents.findIndex(
        (intent) => intent.preboundTabId === tabId
      );
      if (preIdx >= 0) {
        preboundIntent = draft.pendingIntents.splice(preIdx, 1)[0];
      }

      currentMapping = draft.tabToNode[tabId];
      if (!preboundIntent && (currentMapping || hadRedirect)) {
        const srcIdx = [...draft.pendingIntents]
          .reverse()
          .findIndex(
            (intent) =>
              intent.sourceTabId === tabId &&
              intent.preboundTabId === undefined &&
              (hadRedirect ||
                !intent.expectedUrl ||
                normalizeUrl(intent.expectedUrl) === normalized)
          );
        if (srcIdx >= 0) {
          const realIdx = draft.pendingIntents.length - 1 - srcIdx;
          sourceIntent = draft.pendingIntents.splice(realIdx, 1)[0];
        }
      }
    });

    // Case 1: Prebound intent (from openTermSearchInGroup or onCreatedNavigationTarget)
    if (preboundIntent) {
      return this.attachCommittedNode({
        tabId,
        trailId: preboundIntent.trailId,
        fromNodeId: preboundIntent.sourceNodeId,
        url,
        normalized,
        title,
        isSearchHub: searchInfo.isSearchHub,
        trigger: preboundIntent.trigger,
        term: preboundIntent.term ?? searchInfo.query,
        contextSnippet: preboundIntent.contextSnippet,
        searchQuery: preboundIntent.searchQuery ?? searchInfo.query,
      });
    }

    // Case 1b: Redirected intent from a multi-topic feed (e.g. clicking t.co on x.com/home in same tab)
    if (sourceIntent && !currentMapping) {
      return this.attachCommittedNode({
        tabId,
        trailId: sourceIntent.trailId,
        fromNodeId: sourceIntent.sourceNodeId,
        url,
        normalized,
        title,
        isSearchHub: searchInfo.isSearchHub,
        trigger: sourceIntent.trigger,
        term: sourceIntent.term ?? searchInfo.query,
        contextSnippet: sourceIntent.contextSnippet,
        searchQuery: sourceIntent.searchQuery ?? searchInfo.query,
      });
    }

    // Case 2: Unmapped tab — do not pull random browsing into any trail.
    if (!currentMapping) {
      return null;
    }

    const currentNode = await this.db.nodes.get(currentMapping.nodeId);
    if (!currentNode) {
      return null;
    }

    // Same URL reload / commit: just refresh metadata and keep active tab binding.
    if (currentNode.normalizedUrl === normalized) {
      await this.db.nodes.update(currentNode.id, {
        tabId,
        title: title || currentNode.title,
        lastActiveAt: nowMs,
      });
      return this.db.nodes.get(currentNode.id).then((n) => n ?? null);
    }

    const shouldContinueTrail =
      Boolean(sourceIntent) ||
      transitionType === 'link' ||
      transitionType === 'form_submit';

    if (shouldContinueTrail) {
      await this.flushActiveFocusDwell(tabId);
      await this.db.nodes.update(currentNode.id, {
        tabId: undefined,
        lastActiveAt: nowMs,
      });
      return this.attachCommittedNode({
        tabId,
        trailId: currentMapping.trailId,
        fromNodeId: currentNode.id,
        url,
        normalized,
        title,
        isSearchHub: searchInfo.isSearchHub,
        trigger: sourceIntent?.trigger ?? 'same_tab_nav',
        term: sourceIntent?.term ?? searchInfo.query,
        contextSnippet: sourceIntent?.contextSnippet,
        searchQuery: sourceIntent?.searchQuery ?? searchInfo.query,
      });
    }

    // Explicit detachment (typed / auto_bookmark / start_page / etc.) without intent.
    if (DETACH_TRANSITION_TYPES.has(transitionType)) {
      await this.flushActiveFocusDwell(tabId);
      await this.db.nodes.update(currentNode.id, {
        tabId: undefined,
        lastActiveAt: nowMs,
      });
      await this.sessionStore.update((draft) => {
        delete draft.tabToNode[tabId];
      });
      this.broadcastToPanels({
        type: 'TRAIL_UPDATED',
        trailId: currentMapping.trailId,
      });
    }

    return null;
  }

  private async attachCommittedNode(params: {
    tabId: number;
    trailId: string;
    fromNodeId: string;
    url: string;
    normalized: string;
    title?: string;
    isSearchHub: boolean;
    trigger: TriggerKind;
    term?: string;
    contextSnippet?: string;
    searchQuery?: string;
  }): Promise<TrailNode> {
    const nowMs = this.now();
    let targetNode = await this.db.nodes
      .where('[trailId+normalizedUrl]')
      .equals([params.trailId, params.normalized])
      .first();

    if (targetNode) {
      await this.db.nodes.update(targetNode.id, {
        tabId: params.tabId,
        url: params.url,
        title: params.title || targetNode.title,
        isSearchHub: targetNode.isSearchHub || params.isSearchHub,
        lastActiveAt: nowMs,
      });
      targetNode = {
        ...targetNode,
        tabId: params.tabId,
        url: params.url,
        title: params.title || targetNode.title,
        isSearchHub: targetNode.isSearchHub || params.isSearchHub,
        lastActiveAt: nowMs,
      };
    } else {
      targetNode = {
        id: crypto.randomUUID(),
        trailId: params.trailId,
        url: params.url,
        normalizedUrl: params.normalized,
        title: params.title || params.term || params.url,
        tabId: params.tabId,
        dwellMs: 0,
        isSearchHub: params.isSearchHub,
        lookups: [],
        keyTakeaways: [],
        createdAt: nowMs,
        lastActiveAt: nowMs,
      };
      await this.db.nodes.put(targetNode);
    }

    await this.createEdgeIfMissing({
      trailId: params.trailId,
      fromNodeId: params.fromNodeId,
      toNodeId: targetNode.id,
      trigger: params.trigger,
      term: params.term,
      contextSnippet: params.contextSnippet,
      searchQuery: params.searchQuery,
    });

    await this.db.trails.update(params.trailId, { updatedAt: nowMs });

    let tabWindowId: number | undefined;
    try {
      const tab = await this.api.getTab(params.tabId);
      tabWindowId = tab?.windowId;
    } catch {
      tabWindowId = undefined;
    }

    await this.sessionStore.update((draft) => {
      draft.tabToNode[params.tabId] = {
        trailId: params.trailId,
        nodeId: targetNode.id,
      };
      setActiveFocus(draft, tabWindowId, params.tabId, targetNode.id, nowMs);
    });

    this.broadcastToPanels({ type: 'TRAIL_UPDATED', trailId: params.trailId });
    return targetNode;
  }

  async handleTabUpdated(
    tabId: number,
    changeInfo: { title?: string; favIconUrl?: string; groupId?: number },
    tab: TabLike
  ): Promise<void> {
    const session = await this.sessionStore.read();
    const mapping = session.tabToNode[tabId];
    if (!mapping) return;

    if (changeInfo.groupId !== undefined && changeInfo.groupId < 0) {
      // User manually dragged tab out of group: unbind live mapping without deleting history.
      await this.flushActiveFocusDwell(tabId);
      await this.sessionStore.update((draft) => {
        delete draft.tabToNode[tabId];
      });
      this.broadcastToPanels({ type: 'TRAIL_UPDATED', trailId: mapping.trailId });
      return;
    }

    const patch: Partial<TrailNode> = {};
    if (changeInfo.title && !isExcludedTrailUrl(tab.url)) {
      patch.title = changeInfo.title;
    }
    if (changeInfo.favIconUrl) {
      patch.favicon = changeInfo.favIconUrl;
    }
    if (Object.keys(patch).length > 0) {
      await this.db.nodes.update(mapping.nodeId, patch);
      this.broadcastToPanels({ type: 'TRAIL_UPDATED', trailId: mapping.trailId });
    }
  }

  async handleTabActivated(tabId: number, windowId?: number): Promise<void> {
    await this.flushActiveFocusDwell(undefined, windowId);
    const nowMs = this.now();
    let mappedNodeId: string | undefined;

    await this.sessionStore.update((draft) => {
      const mapping = draft.tabToNode[tabId];
      if (mapping) {
        setActiveFocus(draft, windowId, tabId, mapping.nodeId, nowMs);
        mappedNodeId = mapping.nodeId;
      }
    });

    this.broadcastToPanels({
      type: 'ACTIVE_TAB_CHANGED',
      tabId,
      windowId,
      nodeId: mappedNodeId,
    });
  }

  async handleTabRemoved(tabId: number): Promise<void> {
    await this.flushActiveFocusDwell(tabId);
    const nowMs = this.now();
    let removedTrailId: string | undefined;

    await this.sessionStore.update((draft) => {
      const mapping = draft.tabToNode[tabId];
      if (mapping) {
        removedTrailId = mapping.trailId;
        delete draft.tabToNode[tabId];
      }
      if (draft.pendingRedirects && draft.pendingRedirects[tabId]) {
        delete draft.pendingRedirects[tabId];
      }
      draft.pendingIntents = draft.pendingIntents.filter(
        (intent) =>
          intent.sourceTabId !== tabId && intent.preboundTabId !== tabId
      );
    });

    const openNodes = await this.db.nodes.where('tabId').equals(tabId).toArray();
    for (const node of openNodes) {
      await this.db.nodes.update(node.id, {
        tabId: undefined,
        lastActiveAt: nowMs,
      });
      removedTrailId = removedTrailId ?? node.trailId;
    }

    if (removedTrailId) {
      this.broadcastToPanels({ type: 'TRAIL_UPDATED', trailId: removedTrailId });
    }
  }

  async handleTabGroupRemoved(groupId: number): Promise<void> {
    let affectedTrailId: string | undefined;
    await this.sessionStore.update((draft) => {
      affectedTrailId = draft.groupToTrail[groupId];
      delete draft.groupToTrail[groupId];
    });

    if (affectedTrailId) {
      await this.db.trails.update(affectedTrailId, {
        activeGroupId: undefined,
      });
      this.broadcastToPanels({
        type: 'TRAIL_UPDATED',
        trailId: affectedTrailId,
      });
    } else {
      const trails = await this.db.trails
        .where('activeGroupId')
        .equals(groupId)
        .toArray();
      for (const trail of trails) {
        await this.db.trails.update(trail.id, { activeGroupId: undefined });
        this.broadcastToPanels({ type: 'TRAIL_UPDATED', trailId: trail.id });
      }
    }
  }

  /**
   * Rebinds runtime groupId mappings cleanly when Chrome recreates or updates
   * synced/shared Tab Groups (group.shared === true) without losing trail history.
   */
  async handleTabGroupCreatedOrUpdated(group: {
    id: number;
    windowId: number;
    title?: string;
    shared?: boolean;
  }): Promise<string | null> {
    if (group.id < 0) return null;
    const session = await this.sessionStore.read();
    const existingTrailId = session.groupToTrail[group.id];
    if (existingTrailId) {
      return existingTrailId;
    }

    let matchedTrailId: string | undefined;
    if (typeof this.api.queryTabs === 'function') {
      try {
        const tabs = await this.api.queryTabs({
          groupId: group.id,
          windowId: group.windowId,
        });
        for (const tab of tabs) {
          if (tab.id !== undefined && session.tabToNode[tab.id]) {
            matchedTrailId = session.tabToNode[tab.id]!.trailId;
            break;
          }
        }
      } catch {
        // Ignore transient query errors.
      }
    }

    if (!matchedTrailId && group.title?.trim()) {
      const targetTitle = group.title.trim();
      const candidates = await this.db.trails
        .where('status')
        .equals('active')
        .toArray();
      const match = candidates.find(
        (t) =>
          t.activeGroupId === undefined &&
          Array.from(t.title).slice(0, 18).join('') === targetTitle
      );
      if (match) matchedTrailId = match.id;
    }

    if (!matchedTrailId) return null;

    await this.db.trails.update(matchedTrailId, {
      activeGroupId: group.id,
      updatedAt: this.now(),
    });
    await this.sessionStore.update((draft) => {
      draft.groupToTrail[group.id] = matchedTrailId!;
    });
    this.broadcastToPanels({ type: 'TRAIL_UPDATED', trailId: matchedTrailId });
    return matchedTrailId;
  }

  async saveTermNote(
    tab: TabLike,
    payload: {
      term: string;
      contextSnippet: string;
      explanation: string;
      url: string;
      title: string;
      engine?: TermEngine;
      sources?: TermSource[];
      selector?: TextQuoteSelector;
      anchorScopeId?: string;
      isMultiTopicFeed?: boolean;
    }
  ): Promise<void> {
    if (isExcludedTrailUrl(payload.url)) {
      return;
    }
    const { trail, node } = await this.ensureTrailForSourceTab(
      tab,
      payload.url,
      payload.title,
      payload.term,
      {
        anchorScopeId: payload.anchorScopeId,
        isMultiTopicFeed: payload.isMultiTopicFeed,
      }
    );
    const termKey = payload.term.trim().toLowerCase();
    const snippetHash = hashText(payload.contextSnippet);
    const existingIdx = node.lookups.findIndex(
      (lk) =>
        lk.term.trim().toLowerCase() === termKey &&
        hashText(lk.contextSnippet) === snippetHash
    );
    const nowMs = this.now();
    if (existingIdx >= 0) {
      const existing = node.lookups[existingIdx]!;
      if (payload.selector && !existing.selector) {
        const nextLookups = [...node.lookups];
        nextLookups[existingIdx] = {
          ...existing,
          selector: payload.selector,
        };
        await this.db.nodes.update(node.id, {
          lookups: nextLookups,
          lastActiveAt: nowMs,
        });
        await this.db.trails.update(trail.id, { updatedAt: nowMs });
        this.broadcastToPanels({ type: 'TRAIL_UPDATED', trailId: trail.id });
      }
      return;
    }

    await this.db.nodes.update(node.id, {
      lookups: [
        ...node.lookups,
        {
          id: crypto.randomUUID(),
          term: payload.term.trim(),
          contextSnippet: payload.contextSnippet.trim().slice(0, 200),
          explanation: payload.explanation.trim(),
          engine: payload.engine ?? 'wiki_mdn',
          selector: payload.selector,
          sources: payload.sources,
          timestamp: nowMs,
        },
      ],
      lastActiveAt: nowMs,
    });
    await this.db.trails.update(trail.id, { updatedAt: nowMs });
    this.broadcastToPanels({ type: 'TRAIL_UPDATED', trailId: trail.id });
  }

  async getSavedLookupsForUrl(
    url: string,
    anchorScopeId?: string
  ): Promise<TermLookup[]> {
    const normalized = normalizeUrl(url);
    if (!normalized) return [];

    const matchedNodes = await this.db.nodes
      .where('normalizedUrl')
      .equals(normalized)
      .toArray();
    const filtered =
      anchorScopeId && anchorScopeId !== 'page'
        ? matchedNodes.filter(
            (n) => !n.anchorScopeId || n.anchorScopeId === anchorScopeId
          )
        : matchedNodes;

    const seen = new Set<string>();
    const results: TermLookup[] = [];
    for (const node of filtered) {
      for (const lookup of node.lookups) {
        if (!lookup.selector) continue;
        const key = `${lookup.term.toLowerCase()}::${lookup.selector.exact}::${lookup.selector.prefix}`;
        if (seen.has(key)) continue;
        seen.add(key);
        results.push(lookup);
      }
    }
    return results;
  }

  async updateNodePageSummary(params: {
    tabId?: number;
    nodeId?: string;
    url: string;
    summary: string;
    anchorScopeId?: string;
  }): Promise<boolean> {
    const trimmed = params.summary.replace(/\s+/g, ' ').trim().slice(0, 1500);
    if (!trimmed) return false;

    let targetNode: TrailNode | undefined;
    if (params.nodeId) {
      targetNode = await this.db.nodes.get(params.nodeId);
    }
    if (!targetNode && params.tabId !== undefined) {
      const session = await this.sessionStore.read();
      const mapped = session.tabToNode[params.tabId];
      if (mapped) {
        targetNode = await this.db.nodes.get(mapped.nodeId);
      }
    }
    if (!targetNode && params.anchorScopeId && params.anchorScopeId !== 'page') {
      targetNode = await this.db.nodes
        .where('anchorScopeId')
        .equals(params.anchorScopeId)
        .first();
    }
    if (!targetNode && params.url) {
      const normalized = normalizeUrl(params.url);
      const candidates = await this.db.nodes
        .where('normalizedUrl')
        .equals(normalized)
        .toArray();
      candidates.sort((a, b) => b.lastActiveAt - a.lastActiveAt);
      targetNode = candidates[0];
    }
    if (!targetNode) return false;

    await this.db.nodes.update(targetNode.id, {
      pageSummary: trimmed,
      lastActiveAt: this.now(),
    });
    return true;
  }

  async addTakeaway(
    trailId: string,
    nodeId: string,
    text: string
  ): Promise<void> {
    const trimmed = text.trim();
    if (!trimmed) return;
    const node = await this.db.nodes.get(nodeId);
    if (!node || node.trailId !== trailId) return;
    const nowMs = this.now();
    await this.db.nodes.update(nodeId, {
      keyTakeaways: [...node.keyTakeaways, trimmed],
      lastActiveAt: nowMs,
    });
    await this.db.trails.update(trailId, { updatedAt: nowMs });
    this.broadcastToPanels({ type: 'TRAIL_UPDATED', trailId });
  }

  async renameTrail(trailId: string, rawTitle: string): Promise<void> {
    const title = rawTitle.trim();
    if (!title) return;
    const trail = await this.db.trails.get(trailId);
    if (!trail) return;
    await this.db.trails.update(trailId, {
      title,
      updatedAt: this.now(),
    });
    if (trail.activeGroupId !== undefined) {
      try {
        await this.api.updateTabGroup(trail.activeGroupId, {
          title: Array.from(title).slice(0, 18).join(''),
        });
      } catch {
        // Group may no longer exist in current browser session.
      }
    }
    this.broadcastToPanels({ type: 'TRAIL_UPDATED', trailId });
  }
}
