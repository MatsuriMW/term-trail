import './style.css';
import { defineContentScript } from 'wxt/utils/define-content-script';
import { createShadowRootUi } from 'wxt/utils/content-script-ui/shadow-root';
import { selectSiteAdapter } from '../../adapters/registry';
import {
  TERM_HIGHLIGHT_ACTIVE_NAME,
  TERM_HIGHLIGHT_BLINDSPOT_NAME,
  TERM_HIGHLIGHT_NAME,
  TERM_HIGHLIGHT_NOTE_NAME,
  injectHighlightStyles,
  removeHighlightStyles,
} from '../../shared/highlight-style';
import type {
  AnchorIdentity,
  ExplanationDepth,
  MasterySnapshot,
  PublicAiPreferences,
  SiteAdapter,
  StreamPortEvent,
  SwToContentMessage,
  TermEngine,
  TermLookup,
  TermSource,
  TermStreamCancelRequest,
  TermStreamRequest,
} from '../../shared/models';
import {
  captureTextQuoteSelector,
  resolveTextQuoteSelector,
} from '../../shared/text-quote-anchor';
import {
  extractSentenceContext,
  hitTestTermRanges,
  scanBlockForTerms,
  type ScannedTermMatch,
} from '../../shared/term-scanner';

const SHADOW_UI_NAME = 'term-trail-card';
const SETTINGS_KEY_HOVER = 'termTrailHoverPreview';
const MAX_ACTIVE_TERMS = 48;
const VIEWPORT_MARGIN_PX = 12;

interface ActiveCardState {
  term: string;
  contextSnippet: string;
  explanation: string;
  depth: ExplanationDepth;
  range: Range;
  anchor: AnchorIdentity;
  requestId: string;
  engine?: TermEngine;
  sources?: TermSource[];
}

interface ScopedTermMatch extends ScannedTermMatch {
  block: Element;
  scopeId: string;
  savedLookup?: TermLookup;
}

function formatEngineLabel(
  engine: TermEngine | undefined,
  cached: boolean | undefined,
  fallbackReason?: string
): string {
  const base =
    engine === 'gemini_nano'
      ? '端侧 Gemini Nano'
      : engine === 'byok'
        ? 'BYOK 直连'
        : 'Wikipedia / MDN';
  if (cached) return `${base} · 本地缓存`;
  if (fallbackReason) return `${base} · 自动回退`;
  return base;
}

function positionCard(card: HTMLElement, anchorRect: DOMRect): void {
  const cardWidth = 312;
  const maxX = Math.max(
    VIEWPORT_MARGIN_PX,
    window.innerWidth - cardWidth - VIEWPORT_MARGIN_PX
  );
  const left = Math.min(Math.max(VIEWPORT_MARGIN_PX, Math.round(anchorRect.left)), maxX);

  const cardHeight = Math.min(460, card.offsetHeight || 280);
  const spaceBelow = window.innerHeight - anchorRect.bottom - VIEWPORT_MARGIN_PX;
  const belowTop = Math.round(anchorRect.bottom + 8);
  const aboveTop = Math.round(anchorRect.top - cardHeight - 8);

  const top =
    spaceBelow >= cardHeight || anchorRect.top < cardHeight
      ? Math.max(
          VIEWPORT_MARGIN_PX,
          Math.min(belowTop, window.innerHeight - cardHeight - VIEWPORT_MARGIN_PX)
        )
      : Math.max(VIEWPORT_MARGIN_PX, aboveTop);

  card.style.left = `${left}px`;
  card.style.top = `${top}px`;
}

function rangeAnchorElement(range: Range): Element {
  return range.startContainer.nodeType === Node.ELEMENT_NODE
    ? (range.startContainer as Element)
    : (range.startContainer.parentElement ?? document.body);
}

export default defineContentScript({
  matches: ['http://*/*', 'https://*/*'],
  excludeMatches: [
    '*://mail.google.com/*',
    '*://outlook.live.com/*',
    '*://*.1password.com/*',
    '*://*.bitwarden.com/*',
    '*://localhost/*',
    '*://127.0.0.1/*',
  ],
  runAt: 'document_idle',
  cssInjectionMode: 'ui',

  async main(ctx) {
    let highlightEnabled = true;
    let hoverPreview = false;
    let defaultDepth: ExplanationDepth = 'plain';
    let showPromptPreview = false;
    let lastObservedUrl = location.href;
    let activeCardState: ActiveCardState | null = null;
    let cardRequestSeq = 0;
    let hoverTimer: number | null = null;
    let lastHoverKey = '';
    let adapter: SiteAdapter | null = null;
    let stopObserver: (() => void) | null = null;
    let matches: ScopedTermMatch[] = [];
    let savedNoteMatches: ScopedTermMatch[] = [];
    let pendingSavedLookups: TermLookup[] = [];
    let reanchorRetryTimer: number | null = null;
    let scannedLengthByBlock = new WeakMap<Element, number>();
    let streamPort: chrome.runtime.Port | null = null;
    let reportedSummaryUrls = new Set<string>();
    let knownTerms = new Set<string>();
    let blindSpotTerms = new Set<string>();
    let lookupCountsByTerm: Record<string, number> = {};

    try {
      const stored = await chrome.storage.local.get(SETTINGS_KEY_HOVER);
      hoverPreview = Boolean(stored[SETTINGS_KEY_HOVER]);
    } catch {
      hoverPreview = false;
    }

    const loadPublicPrefs = async (): Promise<void> => {
      try {
        const resp = (await chrome.runtime.sendMessage({
          type: 'AI_GET_PUBLIC_PREFS',
        })) as { ok?: boolean; prefs?: PublicAiPreferences };
        if (resp?.ok && resp.prefs) {
          defaultDepth = resp.prefs.explanationDepth;
          showPromptPreview = resp.prefs.showPromptPreview;
        }
      } catch {
        // Keep defaults if background is still initializing.
      }
    };
    void loadPublicPrefs();

    injectHighlightStyles(document);

    let cardEl: HTMLElement | null = null;
    let titleEl: HTMLElement | null = null;
    let sourceEl: HTMLElement | null = null;
    let descEl: HTMLElement | null = null;
    let contextEl: HTMLElement | null = null;
    let previewWrapEl: HTMLDetailsElement | null = null;
    let previewPreEl: HTMLPreElement | null = null;
    let sourcesWrapEl: HTMLElement | null = null;
    let sourcesListEl: HTMLElement | null = null;
    let noteBtnEl: HTMLButtonElement | null = null;
    let knownBtnEl: HTMLButtonElement | null = null;
    let depthPlainBtnEl: HTMLButtonElement | null = null;
    let depthTechBtnEl: HTMLButtonElement | null = null;

    const rescanWithCurrentMastery = (): void => {
      if (!adapter || !highlightEnabled) return;
      scannedLengthByBlock = new WeakMap<Element, number>();
      syncAdapterHighlights();
      refreshHighlightRegistry();
    };

    const loadMasterySnapshot = async (): Promise<void> => {
      try {
        const resp = (await chrome.runtime.sendMessage({
          type: 'MASTERY_GET_SNAPSHOT',
        })) as { ok?: boolean; snapshot?: MasterySnapshot };
        if (resp?.ok && resp.snapshot) {
          knownTerms = new Set(resp.snapshot.knownTerms.map((t) => t.toLowerCase()));
          blindSpotTerms = new Set(
            resp.snapshot.blindSpots.map((e) => e.normalizedTerm.toLowerCase())
          );
          lookupCountsByTerm = { ...resp.snapshot.countsByNormalized };
          rescanWithCurrentMastery();
        }
      } catch {
        // Keep empty sets if SW is waking up.
      }
    };
    void loadMasterySnapshot();

    const disconnectStreamPort = (): void => {
      try {
        streamPort?.disconnect();
      } catch {
        // Ignore disconnect errors.
      }
      streamPort = null;
    };

    const refreshHighlightRegistry = (): void => {
      if (!CSS.highlights || typeof Highlight !== 'function') return;
      matches = matches.filter(
        (m) => m.range.startContainer.isConnected && !knownTerms.has(m.normalizedTerm)
      );
      savedNoteMatches = savedNoteMatches.filter(
        (m) => m.range.startContainer.isConnected
      );
      if (!highlightEnabled) {
        CSS.highlights.delete(TERM_HIGHLIGHT_NAME);
        CSS.highlights.delete(TERM_HIGHLIGHT_BLINDSPOT_NAME);
        CSS.highlights.delete(TERM_HIGHLIGHT_NOTE_NAME);
        return;
      }
      const regularRanges: Range[] = [];
      const blindRanges: Range[] = [];
      for (const m of matches) {
        if (blindSpotTerms.has(m.normalizedTerm)) {
          blindRanges.push(m.range);
        } else {
          regularRanges.push(m.range);
        }
      }
      if (regularRanges.length === 0) {
        CSS.highlights.delete(TERM_HIGHLIGHT_NAME);
      } else {
        CSS.highlights.set(TERM_HIGHLIGHT_NAME, new Highlight(...regularRanges));
      }
      if (blindRanges.length === 0) {
        CSS.highlights.delete(TERM_HIGHLIGHT_BLINDSPOT_NAME);
      } else {
        CSS.highlights.set(TERM_HIGHLIGHT_BLINDSPOT_NAME, new Highlight(...blindRanges));
      }
      if (savedNoteMatches.length === 0) {
        CSS.highlights.delete(TERM_HIGHLIGHT_NOTE_NAME);
      } else {
        CSS.highlights.set(
          TERM_HIGHLIGHT_NOTE_NAME,
          new Highlight(...savedNoteMatches.map((m) => m.range))
        );
      }
    };

    const tryResolveSavedLookups = (lookups: TermLookup[]): TermLookup[] => {
      const alreadyIds = new Set(
        savedNoteMatches.map((m) => m.savedLookup?.id).filter(Boolean)
      );
      const stillPending: TermLookup[] = [];
      let added = false;
      for (const lookup of lookups) {
        if (!lookup.selector || alreadyIds.has(lookup.id)) continue;
        const range = resolveTextQuoteSelector(lookup.selector, document.body);
        if (!range || !range.startContainer.isConnected) {
          stillPending.push(lookup);
          continue;
        }
        savedNoteMatches.push({
          term: lookup.term,
          normalizedTerm: lookup.term.toLowerCase(),
          range,
          block: rangeAnchorElement(range),
          scopeId: 'saved-note',
          savedLookup: lookup,
        });
        alreadyIds.add(lookup.id);
        added = true;
      }
      if (added) {
        refreshHighlightRegistry();
      }
      return stillPending;
    };

    const scheduleReanchorRetry = (): void => {
      if (pendingSavedLookups.length === 0 || reanchorRetryTimer !== null) return;
      reanchorRetryTimer = window.setTimeout(() => {
        reanchorRetryTimer = null;
        if (pendingSavedLookups.length === 0) return;
        pendingSavedLookups = tryResolveSavedLookups(pendingSavedLookups);
      }, 400);
    };

    const reanchorSavedLookups = async (): Promise<void> => {
      const targetUrl = location.href;
      try {
        const resp = (await chrome.runtime.sendMessage({
          type: 'PAGE_SAVED_LOOKUPS_REQUEST',
          url: targetUrl,
        })) as { ok?: boolean; lookups?: TermLookup[] };
        if (location.href !== targetUrl || !resp?.ok || !Array.isArray(resp.lookups)) {
          return;
        }
        savedNoteMatches = [];
        pendingSavedLookups = tryResolveSavedLookups(resp.lookups);
        refreshHighlightRegistry();
      } catch {
        // Ignore if background is unavailable.
      }
    };

    const reportPageSummaryIfNeeded = (): void => {
      if (!adapter || adapter.id !== 'generic') return;
      const anchor = adapter.resolveAnchorIdentity(document.body);
      const urlKey = anchor.canonicalUrl || location.href;
      if (reportedSummaryUrls.has(urlKey)) return;
      const roots = adapter.getReadableRoots();
      const rawText = (roots.length > 0 ? roots : [document.body])
        .map((el) => el.textContent ?? '')
        .join(' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 1200);
      if (rawText.length < 80) return;
      reportedSummaryUrls.add(urlKey);
      void chrome.runtime
        .sendMessage({
          type: 'PAGE_SUMMARY_REPORT',
          url: urlKey,
          title: anchor.title,
          summary: rawText,
          anchorScopeId: anchor.scopeId,
        })
        .catch(() => {});
    };

    const syncAdapterHighlights = (): void => {
      if (!adapter || !highlightEnabled) {
        CSS.highlights?.delete(TERM_HIGHLIGHT_NAME);
        return;
      }

      matches = matches.filter(
        (m) => m.block.isConnected && m.range.startContainer.isConnected
      );

      const seenByScope = new Map<string, Set<string>>();
      const getSeenSet = (scopeId: string): Set<string> => {
        let set = seenByScope.get(scopeId);
        if (!set) {
          set = new Set<string>();
          seenByScope.set(scopeId, set);
        }
        return set;
      };
      for (const existing of matches) {
        getSeenSet(existing.scopeId).add(existing.normalizedTerm);
      }

      const maxPerBlock = adapter.id === 'x-twitter' ? 6 : 3;
      const readableBlocks = adapter.getReadableRoots();

      for (const block of readableBlocks) {
        if (!block.isConnected) continue;
        const currentLen = (block.textContent ?? '').length;
        const prevLen = scannedLengthByBlock.get(block);
        if (prevLen === currentLen) {
          continue;
        }

        if (prevLen !== undefined) {
          const removed = matches.filter((m) => m.block === block);
          matches = matches.filter((m) => m.block !== block);
          for (const entry of removed) {
            const stillPresent = matches.some(
              (m) =>
                m.scopeId === entry.scopeId &&
                m.normalizedTerm === entry.normalizedTerm
            );
            if (!stillPresent) {
              seenByScope.get(entry.scopeId)?.delete(entry.normalizedTerm);
            }
          }
        }

        scannedLengthByBlock.set(block, currentLen);
        if (matches.length >= MAX_ACTIVE_TERMS) continue;

        const anchor = adapter.resolveAnchorIdentity(block);
        const scopeSeen = getSeenSet(anchor.scopeId);
        const found = scanBlockForTerms(block, scopeSeen, {
          maxPerBlock,
          maxTotal: MAX_ACTIVE_TERMS,
          currentCount: matches.length,
          knownTerms,
          blindSpotTerms,
        });
        for (const entry of found) {
          matches.push({
            ...entry,
            block,
            scopeId: anchor.scopeId,
          });
        }
      }

      refreshHighlightRegistry();
    };

    const resolveAnchorForRange = (range: Range): AnchorIdentity => {
      const el = rangeAnchorElement(range);
      if (adapter) {
        return adapter.resolveAnchorIdentity(el);
      }
      return {
        canonicalUrl: location.href,
        title: document.title || location.href,
        scopeId: 'page',
        isMultiTopicFeed: false,
      };
    };

    const updateDepthButtons = (depth: ExplanationDepth): void => {
      if (!depthPlainBtnEl || !depthTechBtnEl) return;
      depthPlainBtnEl.classList.toggle('is-active', depth === 'plain');
      depthPlainBtnEl.setAttribute('aria-selected', String(depth === 'plain'));
      depthTechBtnEl.classList.toggle('is-active', depth === 'technical');
      depthTechBtnEl.setAttribute('aria-selected', String(depth === 'technical'));
    };

    const hideCard = (): void => {
      activeCardState = null;
      disconnectStreamPort();
      if (cardEl) {
        cardEl.hidden = true;
      }
      CSS.highlights?.delete(TERM_HIGHLIGHT_ACTIVE_NAME);
    };

    const renderSources = (
      sources: Array<{ label: string; url: string }>,
      term: string,
      contextSnippet: string,
      anchor: AnchorIdentity
    ): void => {
      if (!sourcesWrapEl || !sourcesListEl) return;
      sourcesListEl.textContent = '';
      if (sources.length === 0) {
        sourcesWrapEl.hidden = true;
        return;
      }
      for (const src of sources.slice(0, 3)) {
        const chip = document.createElement('button');
        chip.type = 'button';
        chip.className = 'tt-source-chip';
        chip.textContent = src.label;
        chip.title = src.url;
        chip.addEventListener('click', () => {
          void chrome.runtime.sendMessage({
            type: 'TERM_SEARCH_OPEN',
            term,
            contextSnippet,
            sourceUrl: anchor.canonicalUrl,
            sourceTitle: anchor.title,
            anchorScopeId: anchor.scopeId,
            isMultiTopicFeed: anchor.isMultiTopicFeed,
            mode: 'direct_ref',
            targetUrl: src.url,
          });
          hideCard();
        });
        sourcesListEl.append(chip);
      }
      sourcesWrapEl.hidden = false;
    };

    const ensureStreamPort = (): chrome.runtime.Port => {
      if (streamPort) return streamPort;
      const port = chrome.runtime.connect({ name: 'term-stream' });
      streamPort = port;

      port.onMessage.addListener((rawMsg: unknown) => {
        const event = rawMsg as StreamPortEvent | undefined;
        if (!event || !activeCardState || event.requestId !== activeCardState.requestId) {
          return;
        }
        if (!descEl || !sourceEl || !cardEl || !previewWrapEl || !previewPreEl) return;

        if (event.type === 'chunk') {
          if (descEl.classList.contains('is-loading')) {
            descEl.classList.remove('is-loading');
            descEl.textContent = '';
          }
          activeCardState.explanation += event.delta;
          descEl.textContent = activeCardState.explanation;
          positionCard(cardEl, activeCardState.range.getBoundingClientRect());
          return;
        }

        if (event.type === 'done') {
          descEl.classList.remove('is-loading');
          activeCardState.explanation = event.fullText || activeCardState.explanation;
          activeCardState.engine = event.engine;
          activeCardState.sources = event.sources ?? [];
          descEl.textContent = activeCardState.explanation;
          sourceEl.textContent = formatEngineLabel(
            event.engine,
            event.cached,
            event.fallbackReason
          );
          if (event.fallbackReason) {
            sourceEl.title = event.fallbackReason;
          } else {
            sourceEl.removeAttribute('title');
          }
          if (showPromptPreview && event.promptPreview) {
            previewPreEl.textContent = event.promptPreview;
            previewWrapEl.hidden = false;
          } else {
            previewWrapEl.hidden = true;
          }
          renderSources(
            event.sources ?? [],
            activeCardState.term,
            activeCardState.contextSnippet,
            activeCardState.anchor
          );
          positionCard(cardEl, activeCardState.range.getBoundingClientRect());
          return;
        }

        if (event.type === 'error') {
          descEl.classList.remove('is-loading');
          sourceEl.textContent = '查询暂不可用';
          descEl.textContent = event.message || '后台服务异常，可直接点击「组内搜索深挖」。';
          positionCard(cardEl, activeCardState.range.getBoundingClientRect());
        }
      });

      port.onDisconnect.addListener(() => {
        if (streamPort === port) {
          streamPort = null;
        }
      });

      return port;
    };

    const showSavedNoteCard = (
      lookup: TermLookup,
      range: Range
    ): void => {
      if (
        !cardEl ||
        !titleEl ||
        !sourceEl ||
        !descEl ||
        !contextEl ||
        !sourcesWrapEl ||
        !previewWrapEl ||
        !noteBtnEl
      ) {
        return;
      }
      const anchor = resolveAnchorForRange(range);
      activeCardState = {
        term: lookup.term,
        contextSnippet: lookup.contextSnippet,
        explanation: lookup.explanation,
        depth: defaultDepth,
        range,
        anchor,
        requestId: `saved-${++cardRequestSeq}`,
        engine: lookup.engine,
        sources: lookup.sources,
      };
      titleEl.textContent = lookup.term;
      sourceEl.textContent = `已保存注脚 · ${formatEngineLabel(lookup.engine, true)}`;
      sourceEl.removeAttribute('title');
      descEl.classList.remove('is-loading');
      descEl.textContent = lookup.explanation;
      contextEl.textContent = lookup.contextSnippet || '当前未提取到段落语境。';
      previewWrapEl.hidden = true;
      noteBtnEl.disabled = true;
      noteBtnEl.textContent = '已回标历史注脚';
      updateDepthButtons(defaultDepth);
      renderSources(lookup.sources ?? [], lookup.term, lookup.contextSnippet, anchor);

      if (
        CSS.highlights &&
        typeof Highlight === 'function' &&
        range.startContainer.isConnected
      ) {
        CSS.highlights.set(TERM_HIGHLIGHT_ACTIVE_NAME, new Highlight(range));
      }
      cardEl.hidden = false;
      positionCard(cardEl, range.getBoundingClientRect());
    };

    const showCard = (
      term: string,
      contextSnippet: string,
      range: Range,
      overrideDepth?: ExplanationDepth
    ): void => {
      if (
        !cardEl ||
        !titleEl ||
        !sourceEl ||
        !descEl ||
        !contextEl ||
        !sourcesWrapEl ||
        !previewWrapEl ||
        !noteBtnEl
      ) {
        return;
      }

      const depth = overrideDepth ?? defaultDepth;
      const anchor = resolveAnchorForRange(range);
      const previousRequestId = activeCardState?.requestId;
      if (previousRequestId && streamPort) {
        try {
          const cancelMsg: TermStreamCancelRequest = {
            type: 'TERM_STREAM_CANCEL',
            requestId: previousRequestId,
          };
          streamPort.postMessage(cancelMsg);
        } catch {
          // Port may have already disconnected; next ensureStreamPort reconnects.
        }
      }
      const requestId = `req-${++cardRequestSeq}`;
      activeCardState = {
        term,
        contextSnippet,
        explanation: '',
        depth,
        range,
        anchor,
        requestId,
      };

      titleEl.textContent = term;
      const priorCount = lookupCountsByTerm[term.trim().toLowerCase()] ?? 0;
      sourceEl.textContent =
        priorCount >= 2 ? `已查 ${priorCount} 次 · 盲区词 · 正在生成释义…` : '正在生成释义…';
      sourceEl.removeAttribute('title');
      if (knownBtnEl) {
        const isKnown = knownTerms.has(term.trim().toLowerCase());
        knownBtnEl.disabled = isKnown;
        knownBtnEl.textContent = isKnown ? '已懂' : '已掌握';
      }
      descEl.textContent = '正在连接推理槽位…';
      descEl.classList.add('is-loading');
      contextEl.textContent = contextSnippet || '当前未提取到段落语境。';
      sourcesWrapEl.hidden = true;
      previewWrapEl.hidden = true;
      previewWrapEl.open = false;
      noteBtnEl.disabled = false;
      noteBtnEl.textContent = '记为本页注脚';
      updateDepthButtons(depth);

      if (
        CSS.highlights &&
        typeof Highlight === 'function' &&
        range.startContainer.isConnected
      ) {
        CSS.highlights.set(TERM_HIGHLIGHT_ACTIVE_NAME, new Highlight(range));
      }

      cardEl.hidden = false;
      positionCard(cardEl, range.getBoundingClientRect());

      try {
        const port = ensureStreamPort();
        const req: TermStreamRequest = {
          type: 'TERM_STREAM_REQUEST',
          requestId,
          term,
          contextSnippet,
          explanationDepth: depth,
          url: anchor.canonicalUrl,
          title: anchor.title,
          anchorScopeId: anchor.scopeId,
          isMultiTopicFeed: anchor.isMultiTopicFeed,
        };
        port.postMessage(req);
      } catch {
        descEl.classList.remove('is-loading');
        sourceEl.textContent = '查询暂不可用';
        descEl.textContent = '后台服务连接中断，可直接点击「组内搜索深挖」。';
      }
    };

    const ui = await createShadowRootUi(ctx, {
      name: SHADOW_UI_NAME,
      position: 'inline',
      anchor: 'body',
      append: 'last',
      onMount(container) {
        const card = document.createElement('section');
        card.className = 'tt-card';
        card.setAttribute('role', 'dialog');
        card.setAttribute('aria-label', '术语语境释义');
        card.hidden = true;

        const head = document.createElement('div');
        head.className = 'tt-head';

        const titleWrap = document.createElement('div');
        titleWrap.className = 'tt-title-wrap';
        const title = document.createElement('strong');
        title.className = 'tt-title';
        const source = document.createElement('span');
        source.className = 'tt-source';
        titleWrap.append(title, source);

        const closeBtn = document.createElement('button');
        closeBtn.type = 'button';
        closeBtn.className = 'tt-close';
        closeBtn.setAttribute('aria-label', '关闭术语卡');
        closeBtn.textContent = '×';
        closeBtn.addEventListener('click', hideCard);

        head.append(titleWrap, closeBtn);

        const depthRow = document.createElement('div');
        depthRow.className = 'tt-depth-row';
        depthRow.setAttribute('role', 'tablist');
        depthRow.setAttribute('aria-label', '解释档位');

        const plainBtn = document.createElement('button');
        plainBtn.type = 'button';
        plainBtn.className = 'tt-depth-btn is-active';
        plainBtn.setAttribute('role', 'tab');
        plainBtn.setAttribute('aria-selected', 'true');
        plainBtn.textContent = '通俗';
        plainBtn.addEventListener('click', () => {
          if (!activeCardState || activeCardState.depth === 'plain') return;
          showCard(
            activeCardState.term,
            activeCardState.contextSnippet,
            activeCardState.range,
            'plain'
          );
        });

        const techBtn = document.createElement('button');
        techBtn.type = 'button';
        techBtn.className = 'tt-depth-btn';
        techBtn.setAttribute('role', 'tab');
        techBtn.setAttribute('aria-selected', 'false');
        techBtn.textContent = '专业';
        techBtn.addEventListener('click', () => {
          if (!activeCardState || activeCardState.depth === 'technical') return;
          showCard(
            activeCardState.term,
            activeCardState.contextSnippet,
            activeCardState.range,
            'technical'
          );
        });

        depthRow.append(plainBtn, techBtn);

        const desc = document.createElement('p');
        desc.className = 'tt-desc';

        const ctxBox = document.createElement('div');
        ctxBox.className = 'tt-context';
        const ctxLabel = document.createElement('span');
        ctxLabel.className = 'tt-label';
        ctxLabel.textContent = '原文语境';
        const ctxText = document.createElement('p');
        ctxText.className = 'tt-context-text';
        ctxBox.append(ctxLabel, ctxText);

        const previewDetails = document.createElement('details');
        previewDetails.className = 'tt-prompt-preview';
        previewDetails.hidden = true;
        const previewSummary = document.createElement('summary');
        previewSummary.textContent = '查看发给模型的最小上下文';
        const previewPre = document.createElement('pre');
        previewDetails.append(previewSummary, previewPre);

        const sourcesWrap = document.createElement('div');
        sourcesWrap.className = 'tt-sources';
        sourcesWrap.hidden = true;
        const sourcesLabel = document.createElement('span');
        sourcesLabel.className = 'tt-label';
        sourcesLabel.textContent = '权威信源';
        const sourcesList = document.createElement('div');
        sourcesList.className = 'tt-sources-list';
        sourcesWrap.append(sourcesLabel, sourcesList);

        const actions = document.createElement('div');
        actions.className = 'tt-actions';

        const searchBtn = document.createElement('button');
        searchBtn.type = 'button';
        searchBtn.className = 'tt-btn tt-btn-primary';
        searchBtn.textContent = '组内搜索深挖';
        searchBtn.addEventListener('click', () => {
          if (!activeCardState) return;
          void chrome.runtime.sendMessage({
            type: 'TERM_SEARCH_OPEN',
            term: activeCardState.term,
            contextSnippet: activeCardState.contextSnippet,
            sourceUrl: activeCardState.anchor.canonicalUrl,
            sourceTitle: activeCardState.anchor.title,
            anchorScopeId: activeCardState.anchor.scopeId,
            isMultiTopicFeed: activeCardState.anchor.isMultiTopicFeed,
            mode: 'search',
          });
          hideCard();
        });

        const openPanelBtn = document.createElement('button');
        openPanelBtn.type = 'button';
        openPanelBtn.className = 'tt-btn';
        openPanelBtn.textContent = '打开思维链';
        openPanelBtn.addEventListener('click', () => {
          // Zero await to preserve user gesture for chrome.sidePanel.open().
          void chrome.runtime.sendMessage({ type: 'OPEN_SIDE_PANEL' });
        });

        actions.append(searchBtn, openPanelBtn);

        const noteBtn = document.createElement('button');
        noteBtn.type = 'button';
        noteBtn.className = 'tt-note-btn';
        noteBtn.textContent = '记为本页注脚';
        noteBtn.addEventListener('click', () => {
          if (!activeCardState) return;
          const explanation =
            activeCardState.explanation || desc.textContent || activeCardState.term;
          const selector = captureTextQuoteSelector(
            activeCardState.range,
            document.body
          );
          const savedRange = activeCardState.range.cloneRange();
          const savedLookup: TermLookup = {
            id: `local-${Date.now()}`,
            term: activeCardState.term,
            contextSnippet: activeCardState.contextSnippet,
            explanation,
            engine: activeCardState.engine ?? 'wiki_mdn',
            sources: activeCardState.sources,
            selector: selector ?? undefined,
            timestamp: Date.now(),
          };
          void chrome.runtime.sendMessage({
            type: 'TERM_NOTE_SAVE',
            term: activeCardState.term,
            contextSnippet: activeCardState.contextSnippet,
            explanation,
            url: activeCardState.anchor.canonicalUrl,
            title: activeCardState.anchor.title,
            engine: activeCardState.engine,
            sources: activeCardState.sources,
            selector: selector ?? undefined,
            anchorScopeId: activeCardState.anchor.scopeId,
            isMultiTopicFeed: activeCardState.anchor.isMultiTopicFeed,
          });
          savedNoteMatches.push({
            term: savedLookup.term,
            normalizedTerm: savedLookup.term.toLowerCase(),
            range: savedRange,
            block: rangeAnchorElement(savedRange),
            scopeId: 'saved-note',
            savedLookup,
          });
          refreshHighlightRegistry();
          noteBtn.disabled = true;
          noteBtn.textContent = '已记入本页思维链注脚';
        });

        const secondaryRow = document.createElement('div');
        secondaryRow.className = 'tt-secondary-actions';

        const knownBtn = document.createElement('button');
        knownBtn.type = 'button';
        knownBtn.className = 'tt-known-btn';
        knownBtn.textContent = '已掌握';
        knownBtn.addEventListener('click', () => {
          if (!activeCardState) return;
          const term = activeCardState.term;
          const norm = term.trim().toLowerCase();
          knownTerms.add(norm);
          blindSpotTerms.delete(norm);
          matches = matches.filter((m) => m.normalizedTerm !== norm);
          refreshHighlightRegistry();
          void chrome.runtime.sendMessage({
            type: 'TERM_MASTERY_SET',
            term,
            status: 'known',
          });
          knownBtn.disabled = true;
          knownBtn.textContent = '已懂';
        });

        secondaryRow.append(noteBtn, knownBtn);

        card.append(
          head,
          depthRow,
          desc,
          ctxBox,
          previewDetails,
          sourcesWrap,
          actions,
          secondaryRow
        );
        container.append(card);

        cardEl = card;
        titleEl = title;
        sourceEl = source;
        descEl = desc;
        contextEl = ctxText;
        previewWrapEl = previewDetails;
        previewPreEl = previewPre;
        sourcesWrapEl = sourcesWrap;
        sourcesListEl = sourcesList;
        noteBtnEl = noteBtn;
        knownBtnEl = knownBtn;
        depthPlainBtnEl = plainBtn;
        depthTechBtnEl = techBtn;

        return card;
      },
      onRemove(card) {
        card?.remove();
      },
    });

    ui.mount();

    const mountAdapter = (): void => {
      stopObserver?.();
      stopObserver = null;
      adapter?.dispose();
      adapter = null;
      matches = [];
      savedNoteMatches = [];
      pendingSavedLookups = [];
      if (reanchorRetryTimer !== null) {
        window.clearTimeout(reanchorRetryTimer);
        reanchorRetryTimer = null;
      }
      scannedLengthByBlock = new WeakMap<Element, number>();
      hideCard();
      CSS.highlights?.delete(TERM_HIGHLIGHT_NAME);
      CSS.highlights?.delete(TERM_HIGHLIGHT_BLINDSPOT_NAME);
      CSS.highlights?.delete(TERM_HIGHLIGHT_NOTE_NAME);

      injectHighlightStyles(document);
      void loadMasterySnapshot();
      let currentUrl: URL;
      try {
        currentUrl = new URL(location.href);
      } catch {
        return;
      }

      const nextAdapter = selectSiteAdapter(currentUrl, document);
      if (!nextAdapter) return;

      adapter = nextAdapter;
      stopObserver = nextAdapter.observeDynamicContent(() => {
        syncAdapterHighlights();
        scheduleReanchorRetry();
        reportPageSummaryIfNeeded();
      });
      syncAdapterHighlights();
      void reanchorSavedLookups();
      reportPageSummaryIfNeeded();
    };

    mountAdapter();

    const isEventInsideCard = (e: Event): boolean => {
      const path = e.composedPath();
      return path.some(
        (target) =>
          target instanceof Element &&
          target.tagName.toLowerCase() === SHADOW_UI_NAME
      );
    };

    const reportLinkIntent = (e: MouseEvent): void => {
      if (isEventInsideCard(e)) return;
      const target = e.target as Element | null;
      const anchorEl = target?.closest?.('a[href]') as HTMLAnchorElement | null;
      if (!anchorEl) return;
      const href = anchorEl.href;
      if (!href.startsWith('http://') && !href.startsWith('https://')) return;

      const anchorIdentity = adapter
        ? adapter.resolveAnchorIdentity(anchorEl)
        : {
            canonicalUrl: location.href,
            title: document.title || location.href,
            scopeId: 'page',
            isMultiTopicFeed: false,
          };

      const block = anchorEl.closest('p, li, blockquote, td, h1, h2, h3, article');
      const contextSnippet = (block?.textContent ?? anchorEl.textContent ?? '')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 200);

      void chrome.runtime.sendMessage({
        type: 'LINK_CLICK_INTENT',
        href,
        anchorText: (anchorEl.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 60),
        contextSnippet,
        sourceUrl: anchorIdentity.canonicalUrl,
        sourceTitle: anchorIdentity.title,
        anchorScopeId: anchorIdentity.scopeId,
        isMultiTopicFeed: anchorIdentity.isMultiTopicFeed,
      });
    };

    const onPointerDownCapture = (e: PointerEvent): void => {
      if (e.button !== 0 || isEventInsideCard(e) || !highlightEnabled) return;
      if (!adapter?.shouldInterceptClick(e)) return;
      const hit = hitTestTermRanges(e.clientX, e.clientY, matches);
      if (hit) {
        e.stopImmediatePropagation();
      }
    };

    const onClickCapture = (e: MouseEvent): void => {
      if (isEventInsideCard(e)) return;
      reportLinkIntent(e);

      const target = e.target as Element | null;
      if (target?.closest('a, button, input, textarea, select, [contenteditable="true"]')) {
        return;
      }

      const sel = window.getSelection()?.toString().trim() ?? '';
      if (sel.length >= 2) return;

      if (!highlightEnabled) {
        hideCard();
        return;
      }

      const hit = hitTestTermRanges(e.clientX, e.clientY, [
        ...savedNoteMatches,
        ...matches,
      ]) as ScopedTermMatch | null;
      if (!hit) {
        hideCard();
        return;
      }

      if (adapter?.shouldInterceptClick(e)) {
        e.preventDefault();
        e.stopImmediatePropagation();
      }

      if (hit.savedLookup) {
        showSavedNoteCard(hit.savedLookup, hit.range);
        return;
      }

      const context = adapter
        ? adapter.extractRichContext(hit.range)
        : extractSentenceContext(hit.range, 200);
      showCard(hit.term, context, hit.range);
    };

    const onAuxClickCapture = (e: MouseEvent): void => {
      if (e.button === 1) {
        reportLinkIntent(e);
      }
    };

    const onMouseUp = (e: MouseEvent): void => {
      if (isEventInsideCard(e)) return;
      const target = e.target as Element | null;
      if (target?.closest('input, textarea, select, [contenteditable="true"]')) return;

      const selection = window.getSelection();
      const text = selection?.toString().trim() ?? '';
      if (text.length < 2 || text.length > 24 || !selection || selection.rangeCount === 0) {
        return;
      }

      const range = selection.getRangeAt(0).cloneRange();
      const context = adapter
        ? adapter.extractRichContext(range)
        : extractSentenceContext(range, 200);
      showCard(text, context, range);
    };

    const onPointerMove = (e: PointerEvent): void => {
      if (!hoverPreview || !highlightEnabled || isEventInsideCard(e)) return;
      const hit = hitTestTermRanges(e.clientX, e.clientY, matches);
      if (!hit) {
        if (hoverTimer !== null) {
          window.clearTimeout(hoverTimer);
          hoverTimer = null;
        }
        lastHoverKey = '';
        return;
      }
      const key = `${(hit as ScopedTermMatch).scopeId ?? 'page'}::${hit.normalizedTerm}`;
      if (key === lastHoverKey) return;
      lastHoverKey = key;
      if (hoverTimer !== null) window.clearTimeout(hoverTimer);
      hoverTimer = window.setTimeout(() => {
        if (!hoverPreview || !highlightEnabled) return;
        const context = adapter
          ? adapter.extractRichContext(hit.range)
          : extractSentenceContext(hit.range, 200);
        showCard(hit.term, context, hit.range);
      }, 450);
    };

    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key === 'Escape' && activeCardState) {
        hideCard();
      }
    };

    const handleSpaNavigation = (nextUrl: string): void => {
      if (nextUrl === lastObservedUrl) return;
      lastObservedUrl = nextUrl;
      mountAdapter();
    };

    const onNavigateSuccess = (): void => {
      handleSpaNavigation(location.href);
    };

    const onRuntimeMessage = (rawMsg: unknown): void => {
      const msg = rawMsg as SwToContentMessage | undefined;
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'TOGGLE_HIGHLIGHTS') {
        highlightEnabled = !highlightEnabled;
        if (!highlightEnabled) {
          hideCard();
          CSS.highlights?.delete(TERM_HIGHLIGHT_NAME);
          CSS.highlights?.delete(TERM_HIGHLIGHT_BLINDSPOT_NAME);
          CSS.highlights?.delete(TERM_HIGHLIGHT_NOTE_NAME);
        } else if (!adapter) {
          mountAdapter();
        } else {
          syncAdapterHighlights();
          refreshHighlightRegistry();
        }
      } else if (msg.type === 'MASTERY_UPDATED') {
        void loadMasterySnapshot();
      } else if (msg.type === 'SPA_NAVIGATED') {
        handleSpaNavigation(msg.url);
      } else if (msg.type === 'SETTINGS_UPDATED') {
        if (typeof msg.hoverPreview === 'boolean') {
          hoverPreview = msg.hoverPreview;
          if (!hoverPreview && hoverTimer !== null) {
            window.clearTimeout(hoverTimer);
            hoverTimer = null;
          }
        }
        if (msg.publicAiPrefs) {
          defaultDepth = msg.publicAiPrefs.explanationDepth;
          showPromptPreview = msg.publicAiPrefs.showPromptPreview;
        }
      }
    };

    document.addEventListener('pointerdown', onPointerDownCapture, true);
    document.addEventListener('click', onClickCapture, true);
    document.addEventListener('auxclick', onAuxClickCapture, true);
    document.addEventListener('mouseup', onMouseUp);
    document.addEventListener('pointermove', onPointerMove, { passive: true });
    document.addEventListener('keydown', onKeyDown);
    window.navigation?.addEventListener('navigatesuccess', onNavigateSuccess);
    chrome.runtime.onMessage.addListener(onRuntimeMessage);

    ctx.onInvalidated(() => {
      if (hoverTimer !== null) window.clearTimeout(hoverTimer);
      if (reanchorRetryTimer !== null) window.clearTimeout(reanchorRetryTimer);
      stopObserver?.();
      adapter?.dispose();
      document.removeEventListener('pointerdown', onPointerDownCapture, true);
      document.removeEventListener('click', onClickCapture, true);
      document.removeEventListener('auxclick', onAuxClickCapture, true);
      document.removeEventListener('mouseup', onMouseUp);
      document.removeEventListener('pointermove', onPointerMove);
      document.removeEventListener('keydown', onKeyDown);
      window.navigation?.removeEventListener('navigatesuccess', onNavigateSuccess);
      chrome.runtime.onMessage.removeListener(onRuntimeMessage);
      hideCard();
      CSS.highlights?.delete(TERM_HIGHLIGHT_NAME);
      CSS.highlights?.delete(TERM_HIGHLIGHT_BLINDSPOT_NAME);
      CSS.highlights?.delete(TERM_HIGHLIGHT_NOTE_NAME);
      removeHighlightStyles(document);
    });
  },
});
