import { defineBackground } from 'wxt/utils/define-background';
import { hasOriginPermission } from '../ai/origin-permissions';
import {
  askTrailWithRouter,
  disambiguateSearchQuery,
  generateTrailConvergenceReport,
  resolveTermWithRouter,
  testModelSlotConnection,
  type RouterDeps,
} from '../ai/router';
import type { NanoPromptResult } from '../ai/providers/builtin-nano';
import { readAiSettings, toPublicAiPreferences } from '../ai/settings-store';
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
import {
  readMasterySnapshot,
  setTermMasteryStatus,
} from '../shared/mastery';
import type {
  ExplanationDepth,
  IncomingSwMessage,
  ModelSlotConfig,
  NanoBridgeRequest,
  NanoBridgeResponse,
  PublicAiPreferences,
  StreamPortEvent,
  SwToContentMessage,
  SwToPanelMessage,
  TermLookupResult,
  TermStreamCancelRequest,
  TermStreamRequest,
  TrailChatStreamRequest,
} from '../shared/models';
import { isIgnoredInternalUrl } from '../shared/url-utils';

const MAX_PDF_BYTES = 25 * 1024 * 1024;

async function readResponseBytesWithLimit(
  resp: Response,
  maxBytes: number
): Promise<Uint8Array | null> {
  const clHeader = resp.headers.get('content-length');
  if (clHeader) {
    const contentLength = Number(clHeader);
    if (Number.isFinite(contentLength) && contentLength > maxBytes) {
      await resp.body?.cancel().catch(() => {});
      return null;
    }
  }

  if (resp.body && typeof resp.body.getReader === 'function') {
    const reader = resp.body.getReader();
    const chunks: Uint8Array[] = [];
    let totalBytes = 0;
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        if (!value) continue;
        totalBytes += value.byteLength;
        if (totalBytes > maxBytes) {
          await reader.cancel().catch(() => {});
          return null;
        }
        chunks.push(value);
      }
      const merged = new Uint8Array(totalBytes);
      let offset = 0;
      for (const chunk of chunks) {
        merged.set(chunk, offset);
        offset += chunk.byteLength;
      }
      return merged;
    } finally {
      reader.releaseLock();
    }
  }

  const buffer = await resp.arrayBuffer();
  if (buffer.byteLength > maxBytes) {
    return null;
  }
  return new Uint8Array(buffer);
}

function arrayBufferToBase64(buffer: Uint8Array): string {
  const chunkSize = 0x8000;
  const parts: string[] = [];
  for (let i = 0; i < buffer.length; i += chunkSize) {
    parts.push(String.fromCharCode(...buffer.subarray(i, i + chunkSize)));
  }
  return btoa(parts.join(''));
}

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
    trailContextTerms?: string[];
  }) => Promise<TermLookupResult>;
  getPublicAiPrefs?: () => Promise<PublicAiPreferences>;
  testSlotConnection?: (
    slot: ModelSlotConfig
  ) => Promise<{ ok: boolean; latencyMs: number; detail: string }>;
  invokeWindowNano?: RouterDeps['invokeWindowNano'];
  toggleActiveTabHighlights?: (windowId?: number) => Promise<void>;
  broadcastToAllTabs?: (msg: SwToContentMessage) => Promise<void>;
}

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

async function resolveTrailContextTerms(
  db: TermTrailDb,
  sessionStore: SessionStore,
  params: { tabId?: number; anchorScopeId?: string; isMultiTopicFeed?: boolean }
): Promise<string[]> {
  const session = await sessionStore.read();
  const mapping =
    params.isMultiTopicFeed && params.anchorScopeId
      ? session.scopeToTrail?.[params.anchorScopeId]
      : params.tabId !== undefined
        ? session.tabToNode[params.tabId]
        : undefined;
  if (!mapping) return [];

  const [nodes, edges] = await Promise.all([
    db.nodes.where('trailId').equals(mapping.trailId).toArray(),
    db.edges.where('trailId').equals(mapping.trailId).toArray(),
  ]);

  const terms: Array<{ term: string; ts: number }> = [];
  for (const node of nodes) {
    for (const lk of node.lookups) {
      if (lk.term) terms.push({ term: lk.term, ts: lk.timestamp });
    }
  }
  for (const edge of edges) {
    if (edge.term && (edge.trigger === 'term_search' || edge.trigger === 'term_ref')) {
      terms.push({ term: edge.term, ts: edge.createdAt });
    }
  }

  terms.sort((a, b) => b.ts - a.ts);
  const seen = new Set<string>();
  const picked: string[] = [];
  for (const item of terms) {
    const key = item.term.trim().toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    picked.push(item.term.trim());
    if (picked.length >= 5) break;
  }
  return picked;
}

function isExtensionPageSender(sender: chrome.runtime.MessageSender): boolean {
  if (!sender.tab) return true;
  if (
    typeof chrome !== 'undefined' &&
    chrome.runtime?.id &&
    sender.id &&
    sender.id !== chrome.runtime.id
  ) {
    return false;
  }
  const url = sender.url ?? '';
  if (typeof chrome !== 'undefined' && typeof chrome.runtime?.getURL === 'function') {
    return url.startsWith(chrome.runtime.getURL(''));
  }
  return url.startsWith('chrome-extension://');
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
        void deps.sidePanelOpen({ windowId }).catch(() => {
          // Ignore transient gesture/window errors on non-user triggers.
        });
      }
      return false;
    }

    if (msg.type === 'AI_GET_PUBLIC_PREFS' && deps.getPublicAiPrefs) {
      void deps
        .getPublicAiPrefs()
        .then((prefs) => sendResponse({ ok: true, prefs }))
        .catch((err: unknown) =>
          sendResponse({
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          })
        );
      return true;
    }

    if (msg.type === 'AI_TEST_CONNECTION' && deps.testSlotConnection) {
      if (!isExtensionPageSender(sender)) {
        sendResponse({
          ok: false,
          error: 'AI_TEST_CONNECTION is restricted to extension pages',
        });
        return false;
      }
      void deps
        .testSlotConnection(msg.slot)
        .then((result) => sendResponse({ ok: true, result }))
        .catch((err: unknown) =>
          sendResponse({
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          })
        );
      return true;
    }

    if (msg.type === 'TERM_LOOKUP_REQUEST' && deps.lookupTerm) {
      void deps
        .lookupTerm({
          term: msg.term,
          contextSnippet: msg.contextSnippet,
          url: msg.url,
          depth: msg.explanationDepth,
          trailContextTerms: msg.trailContextTerms,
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

      const runOpen = async () => {
        const disambig =
          msg.mode === 'search'
            ? await disambiguateSearchQuery(
                {
                  term: msg.term,
                  contextSnippet: msg.contextSnippet,
                  sourceTitle: msg.sourceTitle,
                },
                { db: deps.db, invokeWindowNano: deps.invokeWindowNano }
              )
            : {
                searchQuery: msg.term,
                groupTitle: undefined,
                disambiguated: false,
              };

        return openTermSearchInGroup(
          {
            db: deps.db!,
            sessionStore: deps.sessionStore,
            api: deps.tabsApi!,
            ensureTrailForSourceTab: (tab, url, title, fallbackTerm, options) =>
              deps.engine!.ensureTrailForSourceTab(
                tab,
                url,
                title,
                fallbackTerm,
                options
              ),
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
            searchQuery: disambig.searchQuery,
            groupTitle: disambig.disambiguated ? disambig.groupTitle : undefined,
            contextSnippet: msg.contextSnippet,
            mode: msg.mode,
            targetUrl: msg.targetUrl,
            anchorScopeId: msg.anchorScopeId,
            isMultiTopicFeed: msg.isMultiTopicFeed,
          }
        );
      };

      void runOpen()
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
            engine: msg.engine,
            sources: msg.sources,
            selector: msg.selector,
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

    if (msg.type === 'PAGE_SAVED_LOOKUPS_REQUEST' && deps.engine) {
      void deps.engine
        .getSavedLookupsForUrl(msg.url, msg.anchorScopeId)
        .then((lookups) => sendResponse({ ok: true, lookups }))
        .catch((err: unknown) =>
          sendResponse({
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          })
        );
      return true;
    }

    if (msg.type === 'PAGE_SUMMARY_REPORT' && deps.engine) {
      void deps.engine
        .updateNodePageSummary({
          tabId: sender.tab?.id,
          url: msg.url,
          summary: msg.summary,
          anchorScopeId: msg.anchorScopeId,
        })
        .catch(() => {});
      return false;
    }

    if (msg.type === 'PANEL_STORE_PAGE_SUMMARY' && deps.engine) {
      if (!isExtensionPageSender(sender)) {
        sendResponse({
          ok: false,
          error: 'PANEL_STORE_PAGE_SUMMARY is restricted to extension pages',
        });
        return false;
      }
      void deps.engine
        .updateNodePageSummary({
          nodeId: msg.nodeId,
          url: msg.url,
          summary: msg.summary,
        })
        .then((updated) => sendResponse({ ok: true, updated }))
        .catch((err: unknown) =>
          sendResponse({
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          })
        );
      return true;
    }

    if (msg.type === 'PDF_FETCH_BYTES') {
      if (!isExtensionPageSender(sender)) {
        sendResponse({
          ok: false,
          error: 'PDF_FETCH_BYTES is restricted to extension pages',
        });
        return false;
      }
      void (async () => {
        const rawUrl = msg.url.trim();
        let parsed: URL;
        try {
          parsed = new URL(rawUrl);
        } catch {
          return { ok: false, error: '无效的 PDF URL' };
        }

        if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
          const allowed = await hasOriginPermission(rawUrl);
          if (!allowed) {
            return {
              ok: false,
              needsPermission: true,
              origin: `${parsed.origin}/*`,
              error: `尚未授权读取 ${parsed.origin}`,
            };
          }
        } else if (parsed.protocol !== 'file:') {
          return { ok: false, error: `不支持的 PDF 协议：${parsed.protocol}` };
        }

        const resp = await fetch(rawUrl, {
          credentials: parsed.protocol === 'file:' ? 'omit' : 'include',
        });
        if (!resp.ok) {
          return { ok: false, error: `PDF 下载失败（HTTP ${resp.status}）` };
        }
        const bytes = await readResponseBytesWithLimit(resp, MAX_PDF_BYTES);
        if (!bytes) {
          return { ok: false, error: 'PDF 文件超过 25 MB 限制' };
        }
        return {
          ok: true,
          byteLength: bytes.byteLength,
          base64: arrayBufferToBase64(bytes),
        };
      })()
        .then((result) => sendResponse(result))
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
      if (sourceTabId === undefined) {
        return false;
      }
      void deps.engine.recordLinkClickIntent(sourceTabId, {
        href: msg.href,
        anchorText: msg.anchorText,
        contextSnippet: msg.contextSnippet,
        anchorScopeId: msg.anchorScopeId,
        isMultiTopicFeed: msg.isMultiTopicFeed,
      });
      return false;
    }

    if (msg.type === 'MASTERY_GET_SNAPSHOT' && deps.db) {
      void readMasterySnapshot(deps.db)
        .then((snapshot) => sendResponse({ ok: true, snapshot }))
        .catch((err: unknown) =>
          sendResponse({
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          })
        );
      return true;
    }

    if (msg.type === 'TERM_MASTERY_SET' && deps.db) {
      if (
        typeof msg.term !== 'string' ||
        msg.term.trim().length === 0 ||
        (msg.status !== 'known' && msg.status !== 'learning')
      ) {
        sendResponse({ ok: false, error: 'Invalid TERM_MASTERY_SET payload' });
        return false;
      }
      void setTermMasteryStatus(deps.db, msg.term, msg.status)
        .then(async (entry) => {
          deps.broadcastToPanels?.({ type: 'MASTERY_UPDATED' });
          await deps.broadcastToAllTabs?.({ type: 'MASTERY_UPDATED' });
          sendResponse({ ok: true, entry });
        })
        .catch((err: unknown) =>
          sendResponse({
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          })
        );
      return true;
    }

    if (
      msg.type === 'PANEL_FOCUS_OR_RESTORE_NODE' &&
      deps.db &&
      deps.tabsApi
    ) {
      void restoreOrFocusNode(
        {
          db: deps.db,
          sessionStore: deps.sessionStore,
          api: deps.tabsApi,
          broadcastTrailUpdated: (trailId) =>
            deps.broadcastToPanels?.({ type: 'TRAIL_UPDATED', trailId }),
        },
        msg.trailId,
        msg.nodeId,
        msg.windowId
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
        .toggleActiveTabHighlights(msg.windowId)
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
          draft.tabToNode[msg.tabId] = {
            trailId: msg.trailId,
            nodeId: msg.nodeId,
          };
          if (msg.groupId !== undefined) {
            draft.groupToTrail[msg.groupId] = msg.trailId;
          }
          draft.activeFocus = {
            tabId: msg.tabId,
            nodeId: msg.nodeId,
            enteredAt: Date.now(),
          };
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

  // Side Panel window context hosts the warm Gemini Nano session across SW restarts.
  let nanoBridgePort: chrome.runtime.Port | null = null;
  const pendingNanoRequests = new Map<
    string,
    {
      settle: (res: NanoPromptResult | null) => void;
      onChunk?: (delta: string) => void;
    }
  >();

  const invokeWindowNano = (params: {
    systemPrompt: string;
    userPrompt: string;
    responseConstraint?: Record<string, unknown>;
    onChunk?: (delta: string) => void;
    signal?: AbortSignal;
  }): Promise<NanoPromptResult | null> => {
    const port = nanoBridgePort;
    if (!port || params.signal?.aborted) {
      return Promise.resolve(null);
    }
    const requestId = crypto.randomUUID();
    return new Promise((resolve) => {
      let settled = false;
      const settle = (res: NanoPromptResult | null): void => {
        if (settled) return;
        settled = true;
        pendingNanoRequests.delete(requestId);
        params.signal?.removeEventListener('abort', onAbort);
        resolve(res);
      };
      const onAbort = (): void => {
        settle(null);
      };
      pendingNanoRequests.set(requestId, {
        settle,
        onChunk: params.onChunk,
      });
      params.signal?.addEventListener('abort', onAbort, { once: true });

      const req: NanoBridgeRequest = {
        type: 'NANO_BRIDGE_PROMPT',
        requestId,
        systemPrompt: params.systemPrompt,
        userPrompt: params.userPrompt,
        responseConstraint: params.responseConstraint,
      };
      try {
        port.postMessage(req);
      } catch {
        settle(null);
      }
    });
  };

  const invokeWindowSummarizer = (params: {
    text: string;
    context?: string;
    signal?: AbortSignal;
  }): Promise<string | null> => {
    const port = nanoBridgePort;
    if (!port || params.signal?.aborted) {
      return Promise.resolve(null);
    }
    const requestId = crypto.randomUUID();
    return new Promise((resolve) => {
      let settled = false;
      const settle = (res: NanoPromptResult | null): void => {
        if (settled) return;
        settled = true;
        pendingNanoRequests.delete(requestId);
        params.signal?.removeEventListener('abort', onAbort);
        resolve(res?.fullText ?? null);
      };
      const onAbort = (): void => {
        settle(null);
      };
      pendingNanoRequests.set(requestId, { settle });
      params.signal?.addEventListener('abort', onAbort, { once: true });

      const req: NanoBridgeRequest = {
        type: 'NANO_BRIDGE_SUMMARIZE',
        requestId,
        text: params.text,
        context: params.context,
      };
      try {
        port.postMessage(req);
      } catch {
        settle(null);
      }
    });
  };

  void db.open().catch(() => {});

  const listener = createBackgroundMessageListener({
    sidePanelOpen: (options) => chrome.sidePanel.open(options),
    sessionStore,
    readDbCounts: () => readDbTableCounts(db),
    broadcastToPanels: broadcastMessage,
    db,
    tabsApi,
    engine,
    getPublicAiPrefs: async () => toPublicAiPreferences(await readAiSettings()),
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

  chrome.runtime.onConnect.addListener((port) => {
    if (port.name === 'nano-window-bridge') {
      nanoBridgePort = port;
      port.onMessage.addListener((rawMsg: unknown) => {
        const msg = rawMsg as NanoBridgeResponse | undefined;
        if (!msg || typeof msg !== 'object') return;
        const pending = pendingNanoRequests.get(msg.requestId);
        if (!pending) return;
        if (msg.type === 'chunk') {
          pending.onChunk?.(msg.delta);
        } else if (msg.type === 'done') {
          pending.settle(msg.fullText ? { fullText: msg.fullText } : null);
        } else if (msg.type === 'error') {
          pending.settle(null);
        }
      });
      port.onDisconnect.addListener(() => {
        if (nanoBridgePort === port) {
          nanoBridgePort = null;
        }
        for (const pending of Array.from(pendingNanoRequests.values())) {
          pending.settle(null);
        }
      });
      return;
    }

    if (port.name === 'term-stream') {
      const activeControllers = new Map<string, AbortController>();
      let disconnected = false;

      const safePost = (event: StreamPortEvent): void => {
        if (disconnected) return;
        try {
          port.postMessage(event);
        } catch {
          disconnected = true;
        }
      };

      port.onDisconnect.addListener(() => {
        disconnected = true;
        for (const controller of activeControllers.values()) {
          controller.abort();
        }
        activeControllers.clear();
      });

      port.onMessage.addListener((rawMsg: unknown) => {
        const msg = rawMsg as TermStreamRequest | TermStreamCancelRequest | undefined;
        if (!msg || typeof msg !== 'object') return;
        if (msg.type === 'TERM_STREAM_CANCEL') {
          const controller = activeControllers.get(msg.requestId);
          if (controller) {
            activeControllers.delete(msg.requestId);
            controller.abort();
          }
          return;
        }
        if (msg.type !== 'TERM_STREAM_REQUEST') return;
        const req = msg;

        const controller = new AbortController();
        activeControllers.set(req.requestId, controller);

        void (async () => {
          try {
            const trailContextTerms = await resolveTrailContextTerms(
              db,
              sessionStore,
              {
                tabId: port.sender?.tab?.id,
                anchorScopeId: req.anchorScopeId,
                isMultiTopicFeed: req.isMultiTopicFeed,
              }
            );
            const result = await resolveTermWithRouter(
              {
                term: req.term,
                contextSnippet: req.contextSnippet,
                trailContextTerms,
                explanationDepth: req.explanationDepth,
                url: req.url,
                signal: controller.signal,
                onChunk: (delta) =>
                  safePost({ type: 'chunk', requestId: req.requestId, delta }),
              },
              { db, invokeWindowNano }
            );
            safePost({
              type: 'done',
              requestId: req.requestId,
              fullText: result.explanation,
              engine: result.engine,
              sources: result.sources,
              cached: result.cached,
              promptPreview: result.promptPreview,
              fallbackReason: result.fallbackReason,
            });
          } catch (err) {
            if (!controller.signal.aborted) {
              safePost({
                type: 'error',
                requestId: req.requestId,
                message: err instanceof Error ? err.message : String(err),
              });
            }
          } finally {
            activeControllers.delete(req.requestId);
          }
        })();
      });
    }

    if (port.name === 'trail-chat-stream') {
      // Restrict cross-trail reads and Deep model invocations to extension pages.
      if (port.sender && !isExtensionPageSender(port.sender)) {
        try {
          port.disconnect();
        } catch {
          // Ignore disconnect errors.
        }
        return;
      }
      const activeControllers = new Map<string, AbortController>();
      let disconnected = false;

      const safePost = (event: StreamPortEvent): void => {
        if (disconnected) return;
        try {
          port.postMessage(event);
        } catch {
          disconnected = true;
        }
      };

      port.onDisconnect.addListener(() => {
        disconnected = true;
        for (const controller of activeControllers.values()) {
          controller.abort();
        }
        activeControllers.clear();
      });

      port.onMessage.addListener((rawMsg: unknown) => {
        const req = rawMsg as TrailChatStreamRequest | undefined;
        if (!req || typeof req !== 'object' || typeof req.requestId !== 'string') {
          return;
        }
        const controller = new AbortController();
        activeControllers.set(req.requestId, controller);

        void (async () => {
          try {
            const [trail, nodes, edges] = await Promise.all([
              db.trails.get(req.trailId),
              db.nodes.where('trailId').equals(req.trailId).toArray(),
              db.edges.where('trailId').equals(req.trailId).toArray(),
            ]);
            if (!trail) {
              safePost({
                type: 'error',
                requestId: req.requestId,
                message: '未找到指定思维链',
              });
              return;
            }

            if (req.type === 'TRAIL_SUMMARY_REQUEST') {
              const result = await generateTrailConvergenceReport(
                {
                  trail,
                  nodes,
                  edges,
                  signal: controller.signal,
                  onChunk: (delta) =>
                    safePost({ type: 'chunk', requestId: req.requestId, delta }),
                },
                { db, invokeWindowNano, invokeWindowSummarizer }
              );
              safePost({
                type: 'done',
                requestId: req.requestId,
                fullText: result.fullText,
                engine: result.engine,
                fallbackReason: result.fallbackReason,
              });
            } else if (req.type === 'TRAIL_ASK_REQUEST') {
              const result = await askTrailWithRouter(
                {
                  trail,
                  nodes,
                  edges,
                  question: req.question,
                  history: req.history,
                  signal: controller.signal,
                  onChunk: (delta) =>
                    safePost({ type: 'chunk', requestId: req.requestId, delta }),
                },
                { db, invokeWindowNano }
              );
              safePost({
                type: 'done',
                requestId: req.requestId,
                fullText: result.fullText,
                engine: result.engine,
                fallbackReason: result.fallbackReason,
              });
            }
          } catch (err) {
            if (!controller.signal.aborted) {
              safePost({
                type: 'error',
                requestId: req.requestId,
                message: err instanceof Error ? err.message : String(err),
              });
            }
          } finally {
            activeControllers.delete(req.requestId);
          }
        })();
      });
    }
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
    if (details.frameId !== 0 || isIgnoredInternalUrl(details.url)) {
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
    if (details.frameId !== 0 || isIgnoredInternalUrl(details.url)) {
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
