import './style.css';
import { defineContentScript } from 'wxt/utils/define-content-script';
import { createShadowRootUi } from 'wxt/utils/content-script-ui/shadow-root';
import { selectSiteAdapter } from '../../adapters/registry';
import {
  TERM_HIGHLIGHT_ACTIVE_NAME,
  TERM_HIGHLIGHT_NAME,
  injectHighlightStyles,
  removeHighlightStyles,
} from '../../shared/highlight-style';
import type {
  AnchorIdentity,
  SiteAdapter,
  SwToContentMessage,
  TermLookupResult,
} from '../../shared/models';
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
  range: Range;
  anchor: AnchorIdentity;
  requestId: number;
}

interface ScopedTermMatch extends ScannedTermMatch {
  block: Element;
  scopeId: string;
}

function positionCard(card: HTMLElement, anchorRect: DOMRect): void {
  const cardWidth = 312;
  const maxX = Math.max(VIEWPORT_MARGIN_PX, window.innerWidth - cardWidth - VIEWPORT_MARGIN_PX);
  const left = Math.min(Math.max(VIEWPORT_MARGIN_PX, Math.round(anchorRect.left)), maxX);
  const cardHeight = Math.min(440, card.offsetHeight || 260);
  const spaceBelow = window.innerHeight - anchorRect.bottom - VIEWPORT_MARGIN_PX;
  const belowTop = Math.round(anchorRect.bottom + 8);
  const aboveTop = Math.round(anchorRect.top - cardHeight - 8);
  const top =
    spaceBelow >= cardHeight || anchorRect.top < cardHeight
      ? Math.max(VIEWPORT_MARGIN_PX, Math.min(belowTop, window.innerHeight - cardHeight - VIEWPORT_MARGIN_PX))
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
    let lastObservedUrl = location.href;
    let activeCardState: ActiveCardState | null = null;
    let cardRequestSeq = 0;
    let hoverTimer: number | null = null;
    let lastHoverKey = '';
    let adapter: SiteAdapter | null = null;
    let stopObserver: (() => void) | null = null;
    let matches: ScopedTermMatch[] = [];
    let scannedLengthByBlock = new WeakMap<Element, number>();

    try {
      const stored = await chrome.storage.local.get(SETTINGS_KEY_HOVER);
      hoverPreview = Boolean(stored[SETTINGS_KEY_HOVER]);
    } catch {
      hoverPreview = false;
    }

    injectHighlightStyles(document);

    let cardEl: HTMLElement | null = null;
    let titleEl: HTMLElement | null = null;
    let sourceEl: HTMLElement | null = null;
    let descEl: HTMLElement | null = null;
    let contextEl: HTMLElement | null = null;
    let sourcesWrapEl: HTMLElement | null = null;
    let sourcesListEl: HTMLElement | null = null;
    let noteBtnEl: HTMLButtonElement | null = null;

    const refreshHighlightRegistry = (): void => {
      if (!CSS.highlights || typeof Highlight !== 'function') return;
      matches = matches.filter((m) => m.range.startContainer.isConnected);
      if (!highlightEnabled || matches.length === 0) {
        CSS.highlights.delete(TERM_HIGHLIGHT_NAME);
        return;
      }
      CSS.highlights.set(TERM_HIGHLIGHT_NAME, new Highlight(...matches.map((m) => m.range)));
    };

    const syncAdapterHighlights = (): void => {
      if (!adapter || !highlightEnabled) {
        CSS.highlights?.delete(TERM_HIGHLIGHT_NAME);
        return;
      }
      matches = matches.filter((m) => m.block.isConnected && m.range.startContainer.isConnected);
      const seenByScope = new Map<string, Set<string>>();
      const getSeenSet = (scopeId: string): Set<string> => {
        let set = seenByScope.get(scopeId);
        if (!set) {
          set = new Set<string>();
          seenByScope.set(scopeId, set);
        }
        return set;
      };
      for (const existing of matches) getSeenSet(existing.scopeId).add(existing.normalizedTerm);

      const maxPerBlock = adapter.id === 'x-twitter' ? 6 : 3;
      for (const block of adapter.getReadableRoots()) {
        if (!block.isConnected) continue;
        const currentLen = (block.textContent ?? '').length;
        const prevLen = scannedLengthByBlock.get(block);
        if (prevLen === currentLen) continue;
        if (prevLen !== undefined) {
          const removed = matches.filter((m) => m.block === block);
          matches = matches.filter((m) => m.block !== block);
          for (const entry of removed) {
            if (!matches.some((m) => m.scopeId === entry.scopeId && m.normalizedTerm === entry.normalizedTerm)) {
              seenByScope.get(entry.scopeId)?.delete(entry.normalizedTerm);
            }
          }
        }
        scannedLengthByBlock.set(block, currentLen);
        if (matches.length >= MAX_ACTIVE_TERMS) continue;
        const anchor = adapter.resolveAnchorIdentity(block);
        const found = scanBlockForTerms(block, getSeenSet(anchor.scopeId), {
          maxPerBlock,
          maxTotal: MAX_ACTIVE_TERMS,
          currentCount: matches.length,
        });
        for (const entry of found) matches.push({ ...entry, block, scopeId: anchor.scopeId });
      }
      refreshHighlightRegistry();
    };

    const resolveAnchorForRange = (range: Range): AnchorIdentity =>
      adapter
        ? adapter.resolveAnchorIdentity(rangeAnchorElement(range))
        : { canonicalUrl: location.href, title: document.title || location.href, scopeId: 'page', isMultiTopicFeed: false };

    const hideCard = (): void => {
      activeCardState = null;
      if (cardEl) cardEl.hidden = true;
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

    const showCard = (term: string, contextSnippet: string, range: Range): void => {
      if (!cardEl || !titleEl || !sourceEl || !descEl || !contextEl || !sourcesWrapEl || !noteBtnEl) return;
      const anchor = resolveAnchorForRange(range);
      const requestId = ++cardRequestSeq;
      activeCardState = { term, contextSnippet, explanation: '', range, anchor, requestId };

      titleEl.textContent = term;
      sourceEl.textContent = '正在查询 Wikipedia / MDN…';
      descEl.textContent = '正在获取语境摘要…';
      descEl.classList.add('is-loading');
      contextEl.textContent = contextSnippet || '当前未提取到段落语境。';
      sourcesWrapEl.hidden = true;
      noteBtnEl.disabled = false;
      noteBtnEl.textContent = '记作本页注脚（不开新标签）';

      if (CSS.highlights && typeof Highlight === 'function' && range.startContainer.isConnected) {
        CSS.highlights.set(TERM_HIGHLIGHT_ACTIVE_NAME, new Highlight(range));
      }
      cardEl.hidden = false;
      positionCard(cardEl, range.getBoundingClientRect());

      void chrome.runtime
        .sendMessage({
          type: 'TERM_LOOKUP_REQUEST',
          term,
          contextSnippet,
          url: anchor.canonicalUrl,
          title: anchor.title,
        })
        .then((resp: unknown) => {
          if (!activeCardState || activeCardState.requestId !== requestId || !descEl || !sourceEl || !cardEl) return;
          const payload = resp as { ok?: boolean; result?: TermLookupResult; error?: string };
          descEl.classList.remove('is-loading');
          if (payload?.ok && payload.result) {
            activeCardState.explanation = payload.result.explanation;
            descEl.textContent = payload.result.explanation;
            sourceEl.textContent = payload.result.cached ? 'Wikipedia / MDN · 本地缓存' : 'Wikipedia / MDN';
            renderSources(payload.result.sources, term, contextSnippet, anchor);
          } else {
            sourceEl.textContent = '查询暂不可用';
            descEl.textContent = payload?.error ?? `暂时无法获取「${term}」的百科摘要。`;
          }
          positionCard(cardEl, range.getBoundingClientRect());
        })
        .catch(() => {
          if (!activeCardState || activeCardState.requestId !== requestId || !descEl || !sourceEl) return;
          descEl.classList.remove('is-loading');
          sourceEl.textContent = '查询暂不可用';
          descEl.textContent = '后台服务连接中断，可直接点击「组内搜索深挖」。';
        });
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
          void chrome.runtime.sendMessage({ type: 'OPEN_SIDE_PANEL' });
        });
        actions.append(searchBtn, openPanelBtn);

        const noteBtn = document.createElement('button');
        noteBtn.type = 'button';
        noteBtn.className = 'tt-note-btn';
        noteBtn.textContent = '记作本页注脚（不开新标签）';
        noteBtn.addEventListener('click', () => {
          if (!activeCardState) return;
          void chrome.runtime.sendMessage({
            type: 'TERM_NOTE_SAVE',
            term: activeCardState.term,
            contextSnippet: activeCardState.contextSnippet,
            explanation: activeCardState.explanation || desc.textContent || activeCardState.term,
            url: activeCardState.anchor.canonicalUrl,
            title: activeCardState.anchor.title,
            anchorScopeId: activeCardState.anchor.scopeId,
            isMultiTopicFeed: activeCardState.anchor.isMultiTopicFeed,
          });
          noteBtn.disabled = true;
          noteBtn.textContent = '已记入本页思维链注脚';
        });

        card.append(head, desc, ctxBox, sourcesWrap, actions, noteBtn);
        container.append(card);

        cardEl = card;
        titleEl = title;
        sourceEl = source;
        descEl = desc;
        contextEl = ctxText;
        sourcesWrapEl = sourcesWrap;
        sourcesListEl = sourcesList;
        noteBtnEl = noteBtn;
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
      scannedLengthByBlock = new WeakMap<Element, number>();
      hideCard();
      CSS.highlights?.delete(TERM_HIGHLIGHT_NAME);
      injectHighlightStyles(document);
      let currentUrl: URL;
      try {
        currentUrl = new URL(location.href);
      } catch {
        return;
      }
      const nextAdapter = selectSiteAdapter(currentUrl, document);
      if (!nextAdapter) return;
      adapter = nextAdapter;
      stopObserver = nextAdapter.observeDynamicContent(() => syncAdapterHighlights());
      syncAdapterHighlights();
    };
    mountAdapter();

    const isEventInsideCard = (e: Event): boolean =>
      e.composedPath().some((t) => t instanceof Element && t.tagName.toLowerCase() === SHADOW_UI_NAME);

    const reportLinkIntent = (e: MouseEvent): void => {
      if (isEventInsideCard(e)) return;
      const anchorEl = (e.target as Element | null)?.closest?.('a[href]') as HTMLAnchorElement | null;
      if (!anchorEl) return;
      if (!anchorEl.href.startsWith('http://') && !anchorEl.href.startsWith('https://')) return;
      const id = adapter
        ? adapter.resolveAnchorIdentity(anchorEl)
        : { canonicalUrl: location.href, title: document.title || location.href, scopeId: 'page', isMultiTopicFeed: false };
      const block = anchorEl.closest('p, li, blockquote, td, h1, h2, h3, article');
      void chrome.runtime.sendMessage({
        type: 'LINK_CLICK_INTENT',
        href: anchorEl.href,
        anchorText: (anchorEl.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 60),
        contextSnippet: (block?.textContent ?? anchorEl.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 200),
        sourceUrl: id.canonicalUrl,
        sourceTitle: id.title,
        anchorScopeId: id.scopeId,
        isMultiTopicFeed: id.isMultiTopicFeed,
      });
    };

    const onPointerDownCapture = (e: PointerEvent): void => {
      if (e.button !== 0 || isEventInsideCard(e) || !highlightEnabled) return;
      if (!adapter?.shouldInterceptClick(e)) return;
      if (hitTestTermRanges(e.clientX, e.clientY, matches)) e.stopImmediatePropagation();
    };

    const onClickCapture = (e: MouseEvent): void => {
      if (isEventInsideCard(e)) return;
      reportLinkIntent(e);
      if ((e.target as Element | null)?.closest('a, button, input, textarea, select, [contenteditable="true"]')) return;
      if ((window.getSelection()?.toString().trim() ?? '').length >= 2) return;
      if (!highlightEnabled) {
        hideCard();
        return;
      }
      const hit = hitTestTermRanges(e.clientX, e.clientY, matches);
      if (!hit) {
        hideCard();
        return;
      }
      if (adapter?.shouldInterceptClick(e)) {
        e.preventDefault();
        e.stopImmediatePropagation();
      }
      showCard(hit.term, adapter ? adapter.extractRichContext(hit.range) : extractSentenceContext(hit.range, 200), hit.range);
    };

    const onAuxClickCapture = (e: MouseEvent): void => {
      if (e.button === 1) reportLinkIntent(e);
    };

    const onMouseUp = (e: MouseEvent): void => {
      if (isEventInsideCard(e)) return;
      if ((e.target as Element | null)?.closest('input, textarea, select, [contenteditable="true"]')) return;
      const sel = window.getSelection();
      const text = sel?.toString().trim() ?? '';
      if (text.length < 2 || text.length > 24 || !sel || sel.rangeCount === 0) return;
      const range = sel.getRangeAt(0).cloneRange();
      showCard(text, adapter ? adapter.extractRichContext(range) : extractSentenceContext(range, 200), range);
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
        showCard(hit.term, adapter ? adapter.extractRichContext(hit.range) : extractSentenceContext(hit.range, 200), hit.range);
      }, 450);
    };

    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key === 'Escape' && activeCardState) hideCard();
    };

    const handleSpaNavigation = (nextUrl: string): void => {
      if (nextUrl === lastObservedUrl) return;
      lastObservedUrl = nextUrl;
      mountAdapter();
    };
    const onNavigateSuccess = (): void => handleSpaNavigation(location.href);

    const onRuntimeMessage = (rawMsg: unknown): void => {
      const msg = rawMsg as SwToContentMessage | undefined;
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'TOGGLE_HIGHLIGHTS') {
        highlightEnabled = !highlightEnabled;
        if (!highlightEnabled) {
          hideCard();
          CSS.highlights?.delete(TERM_HIGHLIGHT_NAME);
        } else if (!adapter) {
          mountAdapter();
        } else {
          syncAdapterHighlights();
        }
      } else if (msg.type === 'SPA_NAVIGATED') {
        handleSpaNavigation(msg.url);
      } else if (msg.type === 'SETTINGS_UPDATED' && typeof msg.hoverPreview === 'boolean') {
        hoverPreview = msg.hoverPreview;
        if (!hoverPreview && hoverTimer !== null) {
          window.clearTimeout(hoverTimer);
          hoverTimer = null;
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
      removeHighlightStyles(document);
    });
  },
});
