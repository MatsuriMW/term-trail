import './style.css';
import { defineContentScript } from 'wxt/utils/define-content-script';
import { createShadowRootUi } from 'wxt/utils/content-script-ui/shadow-root';
import { selectSiteAdapter } from '../../adapters/registry';
import { createTermCardController } from '../../content/term-card-ui';
import {
  SETTINGS_KEY_HOVER,
  SETTINGS_KEY_SELECTION_POPUP,
} from '../../shared/constants';
import {
  TERM_HIGHLIGHT_BLINDSPOT_NAME,
  TERM_HIGHLIGHT_NAME,
  TERM_HIGHLIGHT_NOTE_NAME,
  injectHighlightStyles,
  removeHighlightStyles,
} from '../../shared/highlight-style';
import { shouldOpenSelectionCard } from '../../shared/interaction-prefs';
import type {
  AnchorIdentity,
  ExplanationDepth,
  MasterySnapshot,
  PublicAiPreferences,
  SiteAdapter,
  SwToContentMessage,
  TermLookup,
} from '../../shared/models';
import {
  extractSentenceContext,
  hitTestTermRanges,
  scanBlockForTerms,
  type ScannedTermMatch,
} from '../../shared/term-scanner';
import { resolveTextQuoteSelector } from '../../shared/text-quote-anchor';

const SHADOW_UI_NAME = 'term-trail-card';
const MAX_ACTIVE_TERMS = 48;

interface ScopedTermMatch extends ScannedTermMatch {
  block: Element;
  scopeId: string;
  savedLookup?: TermLookup;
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
    let selectionPopup = false;
    let altHeldAtPointerDown = false;
    let defaultDepth: ExplanationDepth = 'plain';
    let showPromptPreview = false;
    let lastObservedUrl = location.href;
    let hoverTimer: number | null = null;
    let lastHoverKey = '';
    let adapter: SiteAdapter | null = null;
    let stopObserver: (() => void) | null = null;
    let matches: ScopedTermMatch[] = [];
    let savedNoteMatches: ScopedTermMatch[] = [];
    let pendingSavedLookups: TermLookup[] = [];
    let reanchorRetryTimer: number | null = null;
    let scannedLengthByBlock = new WeakMap<Element, number>();
    const reportedSummaryUrls = new Set<string>();
    let knownTerms = new Set<string>();
    let blindSpotTerms = new Set<string>();
    let lookupCountsByTerm: Record<string, number> = {};

    try {
      const stored = await chrome.storage.local.get([
        SETTINGS_KEY_HOVER,
        SETTINGS_KEY_SELECTION_POPUP,
      ]);
      hoverPreview = Boolean(stored[SETTINGS_KEY_HOVER]);
      selectionPopup = Boolean(stored[SETTINGS_KEY_SELECTION_POPUP]);
    } catch {
      hoverPreview = false;
      selectionPopup = false;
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

    const refreshHighlightRegistry = (): void => {
      if (!CSS.highlights || typeof Highlight !== 'function') return;
      matches = matches.filter(
        (m) =>
          m.range.startContainer.isConnected && !knownTerms.has(m.normalizedTerm)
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
        CSS.highlights.set(
          TERM_HIGHLIGHT_BLINDSPOT_NAME,
          new Highlight(...blindRanges)
        );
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

    const cardUi = createTermCardController({
      getDefaultDepth: () => defaultDepth,
      getShowPromptPreview: () => showPromptPreview,
      getKnownTerms: () => knownTerms,
      getLookupCounts: () => lookupCountsByTerm,
      resolveAnchor: resolveAnchorForRange,
      onSaveLocalNote: (savedLookup, savedRange) => {
        savedNoteMatches.push({
          term: savedLookup.term,
          normalizedTerm: savedLookup.term.toLowerCase(),
          range: savedRange,
          block: rangeAnchorElement(savedRange),
          scopeId: 'saved-note',
          savedLookup,
        });
        refreshHighlightRegistry();
      },
      onMarkKnown: (term) => {
        const norm = term.trim().toLowerCase();
        knownTerms.add(norm);
        blindSpotTerms.delete(norm);
        matches = matches.filter((m) => m.normalizedTerm !== norm);
        refreshHighlightRegistry();
      },
    });

    const ui = await createShadowRootUi(ctx, {
      name: SHADOW_UI_NAME,
      position: 'inline',
      anchor: 'body',
      append: 'last',
      onMount: (container) => cardUi.mount(container),
      onRemove: (card) => card?.remove(),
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
      cardUi.hide();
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

    const isEventInsideCard = (e: Event): boolean =>
      e
        .composedPath()
        .some(
          (target) =>
            target instanceof Element &&
            target.tagName.toLowerCase() === SHADOW_UI_NAME
        );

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
        anchorText: (anchorEl.textContent ?? '')
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, 60),
        contextSnippet,
        sourceUrl: anchorIdentity.canonicalUrl,
        sourceTitle: anchorIdentity.title,
        anchorScopeId: anchorIdentity.scopeId,
        isMultiTopicFeed: anchorIdentity.isMultiTopicFeed,
      });
    };

    const resetAltPointerState = (): void => {
      altHeldAtPointerDown = false;
    };

    const onPointerDownCapture = (e: PointerEvent): void => {
      altHeldAtPointerDown = e.button === 0 && e.altKey && !isEventInsideCard(e);
      if (e.button !== 0 || isEventInsideCard(e) || !highlightEnabled) return;
      if (!adapter?.shouldInterceptClick(e)) return;
      if (hitTestTermRanges(e.clientX, e.clientY, matches)) {
        e.stopImmediatePropagation();
      }
    };

    const onClickCapture = (e: MouseEvent): void => {
      if (isEventInsideCard(e)) return;
      reportLinkIntent(e);

      const target = e.target as Element | null;
      if (
        target?.closest(
          'a, button, input, textarea, select, [contenteditable="true"]'
        )
      ) {
        return;
      }

      const sel = window.getSelection()?.toString().trim() ?? '';
      if (sel.length >= 2) return;

      if (!highlightEnabled) {
        cardUi.hide();
        return;
      }

      const hit = hitTestTermRanges(e.clientX, e.clientY, [
        ...savedNoteMatches,
        ...matches,
      ]) as ScopedTermMatch | null;
      if (!hit) {
        cardUi.hide();
        return;
      }

      if (adapter?.shouldInterceptClick(e)) {
        e.preventDefault();
        e.stopImmediatePropagation();
      }

      if (hit.savedLookup) {
        cardUi.showSavedNote(hit.savedLookup, hit.range);
        return;
      }

      const context = adapter
        ? adapter.extractRichContext(hit.range)
        : extractSentenceContext(hit.range, 200);
      cardUi.show(hit.term, context, hit.range);
    };

    const onAuxClickCapture = (e: MouseEvent): void => {
      if (e.button === 1) reportLinkIntent(e);
    };

    const onMouseUp = (e: MouseEvent): void => {
      const altTriggered = e.altKey || altHeldAtPointerDown;
      altHeldAtPointerDown = false;
      if (e.button !== 0 || isEventInsideCard(e)) return;
      const target = e.target as Element | null;
      if (target?.closest('input, textarea, select, [contenteditable="true"]')) {
        return;
      }
      const selection = window.getSelection();
      const text = selection?.toString().trim() ?? '';
      if (
        !selection ||
        selection.rangeCount === 0 ||
        !shouldOpenSelectionCard({
          selectionPopupEnabled: selectionPopup,
          altKey: altTriggered,
          selectedText: text,
        })
      ) {
        return;
      }
      const range = selection.getRangeAt(0).cloneRange();
      const context = adapter
        ? adapter.extractRichContext(range)
        : extractSentenceContext(range, 200);
      cardUi.show(text, context, range);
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
        cardUi.show(hit.term, context, hit.range);
      }, 450);
    };

    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key === 'Escape' && cardUi.isOpen()) {
        cardUi.hide();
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

    const onRuntimeMessage = (
      rawMsg: unknown,
      _sender: chrome.runtime.MessageSender,
      sendResponse: (response?: unknown) => void
    ): void => {
      const msg = rawMsg as SwToContentMessage | undefined;
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'GET_SELECTION_CONTEXT') {
        const selection = window.getSelection();
        if (selection && selection.rangeCount > 0 && !selection.isCollapsed) {
          const range = selection.getRangeAt(0).cloneRange();
          const contextSnippet = adapter
            ? adapter.extractRichContext(range)
            : extractSentenceContext(range, 200);
          const anchor = resolveAnchorForRange(range);
          sendResponse({
            ok: true,
            contextSnippet,
            sourceUrl: anchor.canonicalUrl,
            sourceTitle: anchor.title,
            anchorScopeId: anchor.scopeId,
            isMultiTopicFeed: anchor.isMultiTopicFeed,
          });
          return;
        }
        const anchor = adapter
          ? adapter.resolveAnchorIdentity(document.body)
          : {
              canonicalUrl: location.href,
              title: document.title || location.href,
              scopeId: 'page',
              isMultiTopicFeed: false,
            };
        sendResponse({
          ok: true,
          contextSnippet: '',
          sourceUrl: anchor.canonicalUrl,
          sourceTitle: anchor.title,
          anchorScopeId: anchor.scopeId,
          isMultiTopicFeed: anchor.isMultiTopicFeed,
        });
        return;
      }
      if (msg.type === 'TOGGLE_HIGHLIGHTS') {
        highlightEnabled = !highlightEnabled;
        if (!highlightEnabled) {
          cardUi.hide();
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
        if (typeof msg.selectionPopup === 'boolean') {
          selectionPopup = msg.selectionPopup;
        }
        if (msg.publicAiPrefs) {
          defaultDepth = msg.publicAiPrefs.explanationDepth;
          showPromptPreview = msg.publicAiPrefs.showPromptPreview;
        }
      }
    };

    document.addEventListener('pointerdown', onPointerDownCapture, true);
    document.addEventListener('pointercancel', resetAltPointerState, true);
    document.addEventListener('click', onClickCapture, true);
    document.addEventListener('auxclick', onAuxClickCapture, true);
    document.addEventListener('mouseup', onMouseUp);
    document.addEventListener('pointermove', onPointerMove, { passive: true });
    document.addEventListener('keydown', onKeyDown);
    window.addEventListener('blur', resetAltPointerState);
    window.navigation?.addEventListener('navigatesuccess', onNavigateSuccess);
    chrome.runtime.onMessage.addListener(onRuntimeMessage);

    ctx.onInvalidated(() => {
      if (hoverTimer !== null) window.clearTimeout(hoverTimer);
      if (reanchorRetryTimer !== null) window.clearTimeout(reanchorRetryTimer);
      stopObserver?.();
      adapter?.dispose();
      document.removeEventListener('pointerdown', onPointerDownCapture, true);
      document.removeEventListener('pointercancel', resetAltPointerState, true);
      document.removeEventListener('click', onClickCapture, true);
      document.removeEventListener('auxclick', onAuxClickCapture, true);
      document.removeEventListener('mouseup', onMouseUp);
      document.removeEventListener('pointermove', onPointerMove);
      document.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('blur', resetAltPointerState);
      window.navigation?.removeEventListener('navigatesuccess', onNavigateSuccess);
      chrome.runtime.onMessage.removeListener(onRuntimeMessage);
      cardUi.hide();
      CSS.highlights?.delete(TERM_HIGHLIGHT_NAME);
      CSS.highlights?.delete(TERM_HIGHLIGHT_BLINDSPOT_NAME);
      CSS.highlights?.delete(TERM_HIGHLIGHT_NOTE_NAME);
      removeHighlightStyles(document);
    });
  },
});
