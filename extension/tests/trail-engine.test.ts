import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  openTermSearchInGroup,
  restoreOrFocusNode,
  safeGroupTabs,
  type TabGroupLike,
  type TabLike,
  type TabsOrchestratorApi,
} from '../src/background/tab-group-orchestrator';
import { isExcludedTrailUrl } from '../src/shared/privacy';
import { TrailEngine } from '../src/background/trail-engine';
import { TermTrailDb, createSessionStore } from '../src/shared/db';

function createFakeChromeEnv() {
  let nextTabId = 10;
  let nextGroupId = 100;
  const tabs = new Map<number, TabLike>();
  const groups = new Map<number, TabGroupLike>();
  const searchCalls: Array<{ text: string; tabId: number }> = [];
  const groupCalls: chrome.tabs.GroupOptions[] = [];

  const api: TabsOrchestratorApi = {
    async createTab(options) {
      const id = nextTabId++;
      const tab: TabLike = {
        id,
        windowId: options.windowId ?? 1,
        index: options.index ?? tabs.size,
        groupId: -1,
        pinned: options.pinned ?? false,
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
    async updateTab(tabId, options) {
      const tab = tabs.get(tabId);
      if (!tab) throw new Error(`Tab ${tabId} not found`);
      if (options.url) tab.url = options.url;
      return tab;
    },
    async groupTabs(options) {
      groupCalls.push(options);
      const ids = Array.isArray(options.tabIds)
        ? options.tabIds
        : [options.tabIds];
      const groupId = options.groupId ?? nextGroupId++;
      if (!groups.has(groupId)) {
        const firstTab = tabs.get(ids[0]!);
        groups.set(groupId, {
          id: groupId,
          windowId: options.createProperties?.windowId ?? firstTab?.windowId ?? 1,
          color: 'grey',
        });
      }
      for (const id of ids) {
        const tab = tabs.get(id);
        if (tab) {
          if (tab.pinned) {
            throw new Error('Pinned tabs cannot be grouped');
          }
          tab.groupId = groupId;
        }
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

  return { tabs, groups, searchCalls, groupCalls, api };
}

function createMemorySessionStore() {
  const store = new Map<string, unknown>();
  return createSessionStore({
    async get(key) {
      return { [key]: store.get(key) };
    },
    async set(items) {
      for (const [k, v] of Object.entries(items)) {
        store.set(k, structuredClone(v));
      }
    },
  });
}

describe('Tab group orchestrator & TrailEngine', () => {
  let db: TermTrailDb;
  let nowValue: number;

  beforeEach(async () => {
    nowValue = 1_000_000;
    db = new TermTrailDb(`trail-engine-test-${Math.random()}`);
    await db.open();
  });

  afterEach(async () => {
    db.close();
    await db.delete();
  });

  it('groups 10 consecutive term searches into the exact same Tab Group with zero ghost nodes', async () => {
    const env = createFakeChromeEnv();
    const sessionStore = createMemorySessionStore();
    const broadcasts: string[] = [];
    const engine = new TrailEngine({
      db,
      sessionStore,
      api: env.api,
      broadcastToPanels: (msg) => {
        if (msg.type === 'TRAIL_UPDATED') broadcasts.push(msg.trailId);
      },
      now: () => nowValue,
    });

    const sourceTab: TabLike = {
      id: 1,
      windowId: 1,
      index: 0,
      groupId: -1,
      pinned: false,
      url: 'https://example.com/article',
      title: 'Attention Guide',
    };
    env.tabs.set(1, sourceTab);

    let expectedGroupId: number | undefined;
    for (let i = 0; i < 10; i++) {
      const term = `Concept${i}`;
      const newTab = await openTermSearchInGroup(
        {
          db,
          sessionStore,
          api: env.api,
          ensureTrailForSourceTab: (tab, url, title, fallbackTerm) =>
            engine.ensureTrailForSourceTab(tab, url, title, fallbackTerm),
          broadcastTrailUpdated: () => {},
          now: () => nowValue,
        },
        {
          sourceTab,
          sourceUrl: sourceTab.url!,
          sourceTitle: sourceTab.title!,
          term,
          contextSnippet: `Snippet about ${term}.`,
          mode: 'search',
        }
      );

      if (expectedGroupId === undefined) {
        expectedGroupId = newTab.groupId;
        expect(sourceTab.groupId).toBe(expectedGroupId);
      } else {
        expect(newTab.groupId).toBe(expectedGroupId);
      }

      // Placeholder about:blank commit MUST NOT create a node.
      const ghost = await engine.handleNavigationCommitted({
        tabId: newTab.id!,
        url: 'about:blank',
        transitionType: 'generated',
        frameId: 0,
      });
      expect(ghost).toBeNull();

      // Real search result page commit creates the node & edge.
      const node = await engine.handleNavigationCommitted({
        tabId: newTab.id!,
        url: `https://www.google.com/search?q=${term}`,
        transitionType: 'generated',
        frameId: 0,
        title: `${term} - Google Search`,
      });
      expect(node?.isSearchHub).toBe(true);
    }

    expect(env.groups.size).toBe(1);
    expect(env.searchCalls).toHaveLength(10);
    expect(await db.nodes.count()).toBe(11); // 1 root + 10 search nodes
    expect(await db.edges.count()).toBe(10);
    expect(broadcasts.length).toBeGreaterThan(0);
  });

  it('protects pinned source tabs by grouping only the newly opened tab', async () => {
    const env = createFakeChromeEnv();
    const sessionStore = createMemorySessionStore();
    const engine = new TrailEngine({
      db,
      sessionStore,
      api: env.api,
      broadcastToPanels: () => {},
      now: () => nowValue,
    });

    const pinnedTab: TabLike = {
      id: 2,
      windowId: 1,
      index: 0,
      groupId: -1,
      pinned: true,
      url: 'https://example.com/pinned-doc',
      title: 'Pinned Doc',
    };
    env.tabs.set(2, pinnedTab);

    const newTab = await openTermSearchInGroup(
      {
        db,
        sessionStore,
        api: env.api,
        ensureTrailForSourceTab: (tab, url, title, fallbackTerm) =>
          engine.ensureTrailForSourceTab(tab, url, title, fallbackTerm),
        broadcastTrailUpdated: () => {},
        now: () => nowValue,
      },
      {
        sourceTab: pinnedTab,
        sourceUrl: pinnedTab.url!,
        sourceTitle: pinnedTab.title!,
        term: 'KV Cache',
        contextSnippet: 'KV Cache avoids recomputing keys and values.',
        mode: 'search',
      }
    );

    expect(pinnedTab.groupId).toBe(-1);
    expect(newTab.groupId).toBeGreaterThanOrEqual(0);
    expect(env.groupCalls[0]?.tabIds).toEqual([newTab.id]);
  });

  it('retries safeGroupTabs on "Tabs cannot be edited right now" with backoff', async () => {
    let attempts = 0;
    const sleeps: number[] = [];
    const groupId = await safeGroupTabs(
      {
        async groupTabs() {
          attempts++;
          if (attempts < 3) {
            throw new Error('Tabs cannot be edited right now (user may be dragging a tab).');
          }
          return 77;
        },
        async sleep(ms) {
          sleeps.push(ms);
        },
      },
      { tabIds: [1, 2] }
    );

    expect(groupId).toBe(77);
    expect(attempts).toBe(3);
    expect(sleeps).toEqual([150, 300]);
  });

  it('detaches on typed/auto_bookmark navigation without pulling unrelated sites into the trail', async () => {
    const env = createFakeChromeEnv();
    const sessionStore = createMemorySessionStore();
    const engine = new TrailEngine({
      db,
      sessionStore,
      api: env.api,
      broadcastToPanels: () => {},
      now: () => nowValue,
    });

    const tab: TabLike = {
      id: 3,
      windowId: 1,
      index: 0,
      groupId: -1,
      url: 'https://example.com/start',
      title: 'Start',
    };
    env.tabs.set(3, tab);
    await engine.ensureTrailForSourceTab(tab, tab.url!, tab.title!);

    nowValue += 5000;
    const typedResult = await engine.handleNavigationCommitted({
      tabId: 3,
      url: 'https://news.example/unrelated',
      transitionType: 'typed',
      frameId: 0,
    });
    expect(typedResult).toBeNull();
    expect(await db.nodes.count()).toBe(1);
    const sessionAfterTyped = await sessionStore.read();
    expect(sessionAfterTyped.tabToNode[3]).toBeUndefined();

    const rootNode = (await db.nodes.toArray())[0];
    expect(rootNode?.dwellMs).toBe(5000);
    expect(rootNode?.tabId).toBeUndefined();
  });

  it('converges duplicate normalized URLs into one DAG node and restores closed tabs into the group', async () => {
    const env = createFakeChromeEnv();
    const sessionStore = createMemorySessionStore();
    const engine = new TrailEngine({
      db,
      sessionStore,
      api: env.api,
      broadcastToPanels: () => {},
      now: () => nowValue,
    });

    const rootTab: TabLike = {
      id: 5,
      windowId: 1,
      index: 0,
      groupId: -1,
      url: 'https://example.com/root',
      title: 'Root',
    };
    env.tabs.set(5, rootTab);

    const refTab = await openTermSearchInGroup(
      {
        db,
        sessionStore,
        api: env.api,
        ensureTrailForSourceTab: (tab, url, title, fallbackTerm) =>
          engine.ensureTrailForSourceTab(tab, url, title, fallbackTerm),
        broadcastTrailUpdated: () => {},
        now: () => nowValue,
      },
      {
        sourceTab: rootTab,
        sourceUrl: rootTab.url!,
        sourceTitle: rootTab.title!,
        term: 'MDN',
        contextSnippet: 'Read MDN docs.',
        mode: 'direct_ref',
        targetUrl: 'https://developer.mozilla.org/en-US/?utm_source=test',
      }
    );
    const groupId = refTab.groupId;

    const firstNode = await engine.handleNavigationCommitted({
      tabId: refTab.id!,
      url: 'https://developer.mozilla.org/en-US/?utm_source=test',
      transitionType: 'link',
      frameId: 0,
      title: 'MDN Home',
    });
    expect(firstNode).not.toBeNull();

    // Close the ref tab
    env.tabs.delete(refTab.id!);
    await engine.handleTabRemoved(refTab.id!);
    expect((await db.nodes.get(firstNode!.id))?.tabId).toBeUndefined();

    // Revisit same normalized URL from root tab via link click -> reuses existing node
    await engine.recordLinkClickIntent(5, {
      href: 'https://developer.mozilla.org/en-US#top',
      anchorText: 'MDN again',
      contextSnippet: 'Second link to MDN.',
    });
    await engine.handleCreatedNavigationTarget({
      sourceTabId: 5,
      tabId: 88,
      url: 'https://developer.mozilla.org/en-US#top',
    });
    const converged = await engine.handleNavigationCommitted({
      tabId: 88,
      url: 'https://developer.mozilla.org/en-US#top',
      transitionType: 'link',
      frameId: 0,
      title: 'MDN Home',
    });
    expect(converged?.id).toBe(firstNode!.id);
    expect(await db.nodes.count()).toBe(2);

    // Simulate group removal -> history must remain intact
    env.groups.delete(groupId);
    await engine.handleTabGroupRemoved(groupId);
    expect(await db.nodes.count()).toBe(2);
    expect((await db.trails.get(firstNode!.trailId))?.activeGroupId).toBeUndefined();

    // Restore closed tab -> recreates group and rebinds without duplicating nodes
    env.tabs.delete(88);
    await engine.handleTabRemoved(88);
    const restored = await restoreOrFocusNode(
      {
        db,
        sessionStore,
        api: env.api,
        broadcastTrailUpdated: vi.fn(),
        now: () => nowValue,
      },
      firstNode!.trailId,
      firstNode!.id
    );
    expect(restored?.groupId).toBeGreaterThanOrEqual(0);
    expect((await db.nodes.get(firstNode!.id))?.tabId).toBe(restored?.id);
    expect(await db.nodes.count()).toBe(2);
  });

  it('keeps historical nodes intact when a user manually drags a tab out of a group', async () => {
    const env = createFakeChromeEnv();
    const sessionStore = createMemorySessionStore();
    const engine = new TrailEngine({
      db,
      sessionStore,
      api: env.api,
      broadcastToPanels: () => {},
      now: () => nowValue,
    });

    const tab: TabLike = {
      id: 9,
      windowId: 1,
      index: 0,
      groupId: 100,
      url: 'https://example.com/drag-me',
      title: 'Dragged',
    };
    env.tabs.set(9, tab);
    await engine.ensureTrailForSourceTab(tab, tab.url!, tab.title!);

    await engine.handleTabUpdated(9, { groupId: -1 }, { ...tab, groupId: -1 });
    expect(await db.nodes.count()).toBe(1);
    expect((await sessionStore.read()).tabToNode[9]).toBeUndefined();
  });

  it('creates separate trails and colored Tab Groups per tweet on x.com/home without binding the feed tab', async () => {
    const env = createFakeChromeEnv();
    const sessionStore = createMemorySessionStore();
    const engine = new TrailEngine({
      db,
      sessionStore,
      api: env.api,
      broadcastToPanels: () => {},
      now: () => nowValue,
    });

    const feedTab: TabLike = {
      id: 20,
      windowId: 1,
      index: 0,
      groupId: -1,
      url: 'https://x.com/home',
      title: 'Home / X',
    };
    env.tabs.set(20, feedTab);

    const search1 = await openTermSearchInGroup(
      {
        db,
        sessionStore,
        api: env.api,
        ensureTrailForSourceTab: (tab, url, title, fallbackTerm, options) =>
          engine.ensureTrailForSourceTab(tab, url, title, fallbackTerm, options),
        broadcastTrailUpdated: () => {},
        now: () => nowValue,
      },
      {
        sourceTab: feedTab,
        sourceUrl: 'https://x.com/alice/status/111',
        sourceTitle: '@alice：PagedAttention',
        term: 'PagedAttention',
        contextSnippet: 'PagedAttention optimizes KV Cache.',
        mode: 'search',
        anchorScopeId: 'status:111',
        isMultiTopicFeed: true,
      }
    );

    const search2 = await openTermSearchInGroup(
      {
        db,
        sessionStore,
        api: env.api,
        ensureTrailForSourceTab: (tab, url, title, fallbackTerm, options) =>
          engine.ensureTrailForSourceTab(tab, url, title, fallbackTerm, options),
        broadcastTrailUpdated: () => {},
        now: () => nowValue,
      },
      {
        sourceTab: feedTab,
        sourceUrl: 'https://x.com/macro/status/222',
        sourceTitle: '@macro：收益率曲线倒挂',
        term: '基差交易',
        contextSnippet: '关注基差交易杠杆。',
        mode: 'search',
        anchorScopeId: 'status:222',
        isMultiTopicFeed: true,
      }
    );

    // Second search on tweet 1 reuses trail 1 and group 1.
    const search1b = await openTermSearchInGroup(
      {
        db,
        sessionStore,
        api: env.api,
        ensureTrailForSourceTab: (tab, url, title, fallbackTerm, options) =>
          engine.ensureTrailForSourceTab(tab, url, title, fallbackTerm, options),
        broadcastTrailUpdated: () => {},
        now: () => nowValue,
      },
      {
        sourceTab: feedTab,
        sourceUrl: 'https://x.com/alice/status/111',
        sourceTitle: '@alice：PagedAttention',
        term: 'KV Cache',
        contextSnippet: 'KV Cache memory fragmentation.',
        mode: 'search',
        anchorScopeId: 'status:111',
        isMultiTopicFeed: true,
      }
    );

    expect(feedTab.groupId).toBe(-1);
    expect(search1.groupId).not.toBe(search2.groupId);
    expect(search1b.groupId).toBe(search1.groupId);
    expect(env.groups.size).toBe(2);

    const allTrails = await db.trails.toArray();
    expect(allTrails).toHaveLength(2);
    expect(new Set(allTrails.map((t) => t.color)).size).toBe(2);
    expect((await sessionStore.read()).tabToNode[20]).toBeUndefined();
  });

  it('merges t.co 302 and JS intermediate hops into the final landing page node', async () => {
    const env = createFakeChromeEnv();
    const sessionStore = createMemorySessionStore();
    const engine = new TrailEngine({
      db,
      sessionStore,
      api: env.api,
      broadcastToPanels: () => {},
      now: () => nowValue,
    });

    const feedTab: TabLike = {
      id: 30,
      windowId: 1,
      index: 0,
      groupId: -1,
      url: 'https://x.com/home',
      title: 'Home / X',
    };
    env.tabs.set(30, feedTab);

    // Pre-create trail for tweet status:555
    await engine.ensureTrailForSourceTab(
      feedTab,
      'https://x.com/alice/status/555',
      '@alice：论文解读',
      'PagedAttention',
      { anchorScopeId: 'status:555', isMultiTopicFeed: true }
    );

    // Case A: HTTP 302 t.co hop in new tab
    await engine.recordLinkClickIntent(30, {
      href: 'https://t.co/abc123',
      anchorText: 't.co/abc123',
      contextSnippet: 'Read the PagedAttention paper.',
      anchorScopeId: 'status:555',
      isMultiTopicFeed: true,
    });
    await engine.handleCreatedNavigationTarget({
      sourceTabId: 30,
      tabId: 31,
      url: 'https://t.co/abc123',
    });
    await engine.handleBeforeNavigate({
      tabId: 31,
      url: 'https://t.co/abc123',
      frameId: 0,
    });
    // Even if t.co briefly commits an intermediate HTML/JS redirect page, ignore it.
    const tcoCommit = await engine.handleNavigationCommitted({
      tabId: 31,
      url: 'https://t.co/abc123',
      transitionType: 'link',
      frameId: 0,
    });
    expect(tcoCommit).toBeNull();

    const landing = await engine.handleNavigationCommitted({
      tabId: 31,
      url: 'https://arxiv.org/abs/2309.06180',
      transitionType: 'link',
      frameId: 0,
      title: 'PagedAttention Paper',
    });
    expect(landing?.url).toBe('https://arxiv.org/abs/2309.06180');

    const allNodes = await db.nodes.toArray();
    expect(allNodes.some((n) => n.url.includes('t.co'))).toBe(false);
    expect(allNodes).toHaveLength(2);
    expect(await db.edges.count()).toBe(1);
  });

  it('isolates activeFocusByWindow across concurrent Chrome windows and rebinds shared Tab Groups', async () => {
    const env = createFakeChromeEnv();
    const sessionStore = createMemorySessionStore();
    const engine = new TrailEngine({
      db,
      sessionStore,
      api: {
        ...env.api,
        queryTabs: async (q) =>
          [...env.tabs.values()].filter(
            (t) =>
              (q.groupId === undefined || t.groupId === q.groupId) &&
              (q.windowId === undefined || t.windowId === q.windowId)
          ),
      },
      broadcastToPanels: () => {},
      now: () => nowValue,
    });
    const tabWinA: TabLike = {
      id: 101,
      windowId: 10,
      index: 0,
      groupId: 501,
      url: 'https://example.com/win-a',
      title: 'Window A 研究',
    };
    const tabWinB: TabLike = {
      id: 202,
      windowId: 20,
      index: 0,
      groupId: 502,
      url: 'https://example.com/win-b',
      title: 'Window B 调研',
    };
    env.tabs.set(101, tabWinA);
    env.tabs.set(202, tabWinB);

    const a = await engine.ensureTrailForSourceTab(tabWinA, tabWinA.url!, tabWinA.title!);
    const b = await engine.ensureTrailForSourceTab(tabWinB, tabWinB.url!, tabWinB.title!);

    await engine.handleTabActivated(101, 10);
    nowValue += 4000;
    await engine.handleTabActivated(202, 20);
    nowValue += 6000;
    const afterBoth = await sessionStore.read();
    expect(afterBoth.activeFocusByWindow?.[10]?.nodeId).toBe(a.node.id);
    expect(afterBoth.activeFocusByWindow?.[20]?.nodeId).toBe(b.node.id);

    // Switching tabs in Window A only flushes Window A dwell time, leaving Window B focus intact.
    await engine.handleTabActivated(999, 10);
    const afterWinASwitch = await sessionStore.read();
    expect(afterWinASwitch.activeFocusByWindow?.[10]).toBeUndefined();
    expect(afterWinASwitch.activeFocusByWindow?.[20]?.nodeId).toBe(b.node.id);
    expect((await db.nodes.get(a.node.id))?.dwellMs).toBe(10_000);

    // Shared Tab Group (group.shared === true) gets reassigned a new groupId cleanly without losing history.
    await engine.handleTabGroupRemoved(501);
    tabWinA.groupId = 901;
    const rebound = await engine.handleTabGroupCreatedOrUpdated({
      id: 901,
      windowId: 10,
      title: a.trail.title,
      shared: true,
    });
    expect(rebound).toBe(a.trail.id);
    expect((await db.trails.get(a.trail.id))?.activeGroupId).toBe(901);
    expect(await db.nodes.count()).toBe(2);
  });

  it('updateNodePageSummary targets the most recently active node when URL exists in multiple trails', async () => {
    const env = createFakeChromeEnv();
    const sessionStore = createMemorySessionStore();
    const engine = new TrailEngine({
      db,
      sessionStore,
      api: env.api,
      broadcastToPanels: () => {},
      now: () => nowValue,
    });
    await db.nodes.bulkPut([
      {
        id: 'old-node',
        trailId: 'trail-old',
        url: 'https://arxiv.org/pdf/2309.06180.pdf',
        normalizedUrl: 'https://arxiv.org/pdf/2309.06180.pdf',
        title: 'Old PDF Node',
        dwellMs: 1000,
        isSearchHub: false,
        lookups: [],
        keyTakeaways: [],
        createdAt: 100,
        lastActiveAt: 200,
      },
      {
        id: 'new-node',
        trailId: 'trail-new',
        url: 'https://arxiv.org/pdf/2309.06180.pdf',
        normalizedUrl: 'https://arxiv.org/pdf/2309.06180.pdf',
        title: 'New PDF Node',
        dwellMs: 1000,
        isSearchHub: false,
        lookups: [],
        keyTakeaways: [],
        createdAt: 300,
        lastActiveAt: 900,
      },
    ]);

    const updated = await engine.updateNodePageSummary({
      url: 'https://arxiv.org/pdf/2309.06180.pdf',
      summary: 'PagedAttention reduces KV cache waste.',
    });
    expect(updated).toBe(true);
    expect((await db.nodes.get('old-node'))?.pageSummary).toBeUndefined();
    expect((await db.nodes.get('new-node'))?.pageSummary).toBe(
      'PagedAttention reduces KV cache waste.'
    );
  });

  it('excludes sensitive hosts and allows local file PDFs in trail recording', async () => {
    expect(isExcludedTrailUrl('https://mail.google.com/mail/u/0/')).toBe(true);
    expect(isExcludedTrailUrl('https://my.1password.com/vault')).toBe(true);
    expect(isExcludedTrailUrl('chrome://extensions')).toBe(true);
    expect(isExcludedTrailUrl('file:///tmp/paper.pdf')).toBe(false);
    expect(isExcludedTrailUrl('file:///tmp/paper.pdf   ')).toBe(false);
    expect(isExcludedTrailUrl('file:///tmp/notes.html')).toBe(true);

    const env = createFakeChromeEnv();
    const sessionStore = createMemorySessionStore();
    const engine = new TrailEngine({
      db,
      sessionStore,
      api: env.api,
      broadcastToPanels: () => {},
      now: () => nowValue,
    });

    const rootTab: TabLike = {
      id: 70,
      windowId: 1,
      index: 0,
      groupId: -1,
      url: 'https://example.com/research',
      title: 'Research Start',
    };
    env.tabs.set(70, rootTab);
    await engine.ensureTrailForSourceTab(rootTab, rootTab.url!, rootTab.title!);

    expect(
      await engine.recordLinkClickIntent(70, {
        href: 'https://mail.google.com/mail/u/0/#inbox',
        anchorText: 'Gmail',
        contextSnippet: 'Open inbox',
      })
    ).toBeNull();
    expect(
      await engine.handleNavigationCommitted({
        tabId: 70,
        url: 'https://mail.google.com/mail/u/0/#inbox',
        transitionType: 'link',
        frameId: 0,
        title: 'Gmail',
      })
    ).toBeNull();
    expect(
      await engine.handleNavigationCommitted({
        tabId: 70,
        url: 'https://my.1password.com/vault',
        transitionType: 'link',
        frameId: 0,
        title: '1Password',
      })
    ).toBeNull();

    expect(await db.nodes.count()).toBe(1);
    expect(await db.edges.count()).toBe(0);
  });
});
