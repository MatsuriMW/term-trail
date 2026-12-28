import {
  askTrailWithRouter,
  generateTrailConvergenceReport,
} from '../ai/deep-router';
import type { NanoPromptResult } from '../ai/providers/builtin-nano';
import { resolveTermWithRouter } from '../ai/router';
import type { SessionStore, TermTrailDb } from '../shared/db';
import type {
  NanoBridgeRequest,
  NanoBridgeResponse,
  StreamPortEvent,
  TermStreamCancelRequest,
  TermStreamRequest,
  TrailChatStreamRequest,
} from '../shared/models';
import { isExtensionPageSender } from './message-router';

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
    if (
      edge.term &&
      (edge.trigger === 'term_search' || edge.trigger === 'term_ref')
    ) {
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

function rejectNonExtensionPort(port: chrome.runtime.Port): boolean {
  if (!port.sender || isExtensionPageSender(port.sender)) return false;
  try {
    port.disconnect();
  } catch {
    // Ignore disconnect errors.
  }
  return true;
}

export function registerPortHandlers(deps: {
  db: TermTrailDb;
  sessionStore: SessionStore;
}) {
  const { db, sessionStore } = deps;

  // Side Panel window context hosts the warm Gemini Nano session across SW restarts.
  let nanoBridgePort: chrome.runtime.Port | null = null;
  const pendingNanoRequests = new Map<
    string,
    {
      settle: (res: NanoPromptResult | null) => void;
      onChunk?: (delta: string) => void;
    }
  >();

  const sendNanoBridge = <T>(
    buildReq: (requestId: string) => NanoBridgeRequest,
    mapResult: (res: NanoPromptResult | null) => T,
    options?: { onChunk?: (delta: string) => void; signal?: AbortSignal }
  ): Promise<T> => {
    const port = nanoBridgePort;
    if (!port || options?.signal?.aborted) {
      return Promise.resolve(mapResult(null));
    }
    const requestId = crypto.randomUUID();
    return new Promise((resolve) => {
      let settled = false;
      const settle = (res: NanoPromptResult | null): void => {
        if (settled) return;
        settled = true;
        pendingNanoRequests.delete(requestId);
        options?.signal?.removeEventListener('abort', onAbort);
        resolve(mapResult(res));
      };
      const onAbort = (): void => {
        settle(null);
      };
      pendingNanoRequests.set(requestId, {
        settle,
        onChunk: options?.onChunk,
      });
      options?.signal?.addEventListener('abort', onAbort, { once: true });

      try {
        port.postMessage(buildReq(requestId));
      } catch {
        settle(null);
      }
    });
  };

  const invokeWindowNano = (params: {
    systemPrompt: string;
    userPrompt: string;
    responseConstraint?: Record<string, unknown>;
    onChunk?: (delta: string) => void;
    signal?: AbortSignal;
  }): Promise<NanoPromptResult | null> =>
    sendNanoBridge(
      (requestId) => ({
        type: 'NANO_BRIDGE_PROMPT',
        requestId,
        systemPrompt: params.systemPrompt,
        userPrompt: params.userPrompt,
        responseConstraint: params.responseConstraint,
      }),
      (res) => res,
      { onChunk: params.onChunk, signal: params.signal }
    );

  const invokeWindowSummarizer = (params: {
    text: string;
    context?: string;
    signal?: AbortSignal;
  }): Promise<string | null> =>
    sendNanoBridge(
      (requestId) => ({
        type: 'NANO_BRIDGE_SUMMARIZE',
        requestId,
        text: params.text,
        context: params.context,
      }),
      (res) => res?.fullText ?? null,
      { signal: params.signal }
    );

  chrome.runtime.onConnect.addListener((port) => {
    if (port.name === 'nano-window-bridge') {
      if (rejectNonExtensionPort(port)) return;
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
        const msg = rawMsg as
          | TermStreamRequest
          | TermStreamCancelRequest
          | undefined;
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
        const controller = new AbortController();
        activeControllers.set(msg.requestId, controller);

        void (async () => {
          try {
            const trailContextTerms = await resolveTrailContextTerms(
              db,
              sessionStore,
              {
                tabId: port.sender?.tab?.id,
                anchorScopeId: msg.anchorScopeId,
                isMultiTopicFeed: msg.isMultiTopicFeed,
              }
            );
            const result = await resolveTermWithRouter(
              {
                term: msg.term,
                contextSnippet: msg.contextSnippet,
                trailContextTerms,
                explanationDepth: msg.explanationDepth,
                url: msg.url,
                signal: controller.signal,
                onChunk: (delta) =>
                  safePost({ type: 'chunk', requestId: msg.requestId, delta }),
              },
              { db, invokeWindowNano }
            );
            safePost({
              type: 'done',
              requestId: msg.requestId,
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
                requestId: msg.requestId,
                message: err instanceof Error ? err.message : String(err),
              });
            }
          } finally {
            activeControllers.delete(msg.requestId);
          }
        })();
      });
      return;
    }

    if (port.name === 'trail-chat-stream') {
      if (rejectNonExtensionPort(port)) return;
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
        if (
          !req ||
          typeof req !== 'object' ||
          typeof req.requestId !== 'string'
        ) {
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

  return { invokeWindowNano, invokeWindowSummarizer };
}
