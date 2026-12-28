import { hasOriginPermission } from '../ai/origin-permissions';
import type { RouterDeps } from '../ai/router';
import type { SessionStore, TermTrailDb, readDbTableCounts } from '../shared/db';
import { readMasterySnapshot, setTermMasteryStatus } from '../shared/mastery';
import type {
  ExplanationDepth,
  IncomingSwMessage,
  ModelSlotConfig,
  PublicAiPreferences,
  SwToContentMessage,
  SwToPanelMessage,
  TermLookupResult,
} from '../shared/models';
import { runTermSearchDeepDive } from './search-deep-dive';
import {
  restoreOrFocusNode,
  type TabsOrchestratorApi,
} from './tab-group-orchestrator';
import type { TrailEngine } from './trail-engine';

const MAX_PDF_BYTES = 25 * 1024 * 1024;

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
  getSearchSuffix?: () => Promise<string>;
  testSlotConnection?: (
    slot: ModelSlotConfig
  ) => Promise<{ ok: boolean; latencyMs: number; detail: string }>;
  invokeWindowNano?: RouterDeps['invokeWindowNano'];
  toggleActiveTabHighlights?: (windowId?: number) => Promise<void>;
  broadcastToAllTabs?: (msg: SwToContentMessage) => Promise<void>;
}

/**
 * Allows extension pages whether hosted in a side panel (no sender.tab)
 * or opened in a regular browser tab (sender.tab set, chrome-extension:// URL).
 * Blocks all web page / content script senders.
 */
export function isExtensionPageSender(
  sender: chrome.runtime.MessageSender
): boolean {
  if (
    typeof chrome !== 'undefined' &&
    chrome.runtime?.id &&
    sender.id &&
    sender.id !== chrome.runtime.id
  ) {
    return false;
  }
  if (!sender.tab) return true;
  const url = sender.url ?? '';
  if (
    typeof chrome !== 'undefined' &&
    typeof chrome.runtime?.getURL === 'function'
  ) {
    return url.startsWith(chrome.runtime.getURL(''));
  }
  return url.startsWith('chrome-extension://');
}

function rejectIfNotExtensionPage(
  sender: chrome.runtime.MessageSender,
  msgType: string,
  sendResponse: (response?: unknown) => void
): boolean {
  if (isExtensionPageSender(sender)) return false;
  sendResponse({
    ok: false,
    error: `${msgType} is restricted to extension pages`,
  });
  return true;
}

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
      if (rejectIfNotExtensionPage(sender, msg.type, sendResponse)) return false;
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
      const hasTabSender =
        sender.tab?.id !== undefined && sender.tab.windowId !== undefined;
      const canQueryActiveTab =
        isExtensionPageSender(sender) && typeof deps.tabsApi.queryTabs === 'function';
      if (!hasTabSender && !canQueryActiveTab) {
        sendResponse({ ok: false, error: 'Missing sender tab context' });
        return false;
      }

      const runOpen = async () => {
        let sourceTab = hasTabSender ? sender.tab! : undefined;
        if (!sourceTab) {
          const queryInfo: chrome.tabs.QueryInfo =
            msg.windowId !== undefined
              ? { active: true, windowId: msg.windowId }
              : { active: true, currentWindow: true };
          const [activeTab] = await deps.tabsApi!.queryTabs!(queryInfo);
          if (activeTab?.id === undefined || activeTab.windowId === undefined) {
            throw new Error('Missing active tab context');
          }
          sourceTab = {
            id: activeTab.id,
            windowId: activeTab.windowId,
            index: activeTab.index,
            groupId: activeTab.groupId,
            pinned: activeTab.pinned,
            url: activeTab.url,
            title: activeTab.title,
            favIconUrl: activeTab.favIconUrl,
          } as chrome.tabs.Tab;
        }

        return runTermSearchDeepDive(
          {
            db: deps.db!,
            sessionStore: deps.sessionStore,
            tabsApi: deps.tabsApi!,
            engine: deps.engine!,
            broadcastToPanels: deps.broadcastToPanels,
            invokeWindowNano: deps.invokeWindowNano,
            getSearchSuffix: deps.getSearchSuffix,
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
      if (rejectIfNotExtensionPage(sender, msg.type, sendResponse)) return false;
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
      if (rejectIfNotExtensionPage(sender, msg.type, sendResponse)) return false;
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

    if (msg.type === 'PANEL_FOCUS_OR_RESTORE_NODE' && deps.db && deps.tabsApi) {
      if (rejectIfNotExtensionPage(sender, msg.type, sendResponse)) return false;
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
      if (rejectIfNotExtensionPage(sender, msg.type, sendResponse)) return false;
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
      if (rejectIfNotExtensionPage(sender, msg.type, sendResponse)) return false;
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
      if (rejectIfNotExtensionPage(sender, msg.type, sendResponse)) return false;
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

    if (msg.type === 'DIAG_SESSION_GET') {
      if (rejectIfNotExtensionPage(sender, msg.type, sendResponse)) return false;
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

    if (msg.type === 'DIAG_SESSION_UPSERT') {
      if (rejectIfNotExtensionPage(sender, msg.type, sendResponse)) return false;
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

    if (msg.type === 'DIAG_DB_COUNTS') {
      if (rejectIfNotExtensionPage(sender, msg.type, sendResponse)) return false;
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
