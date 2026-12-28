import { TERM_HIGHLIGHT_ACTIVE_NAME } from '../shared/highlight-style';
import type {
  AnchorIdentity,
  ExplanationDepth,
  StreamPortEvent,
  TermEngine,
  TermLookup,
  TermSource,
  TermStreamCancelRequest,
  TermStreamRequest,
} from '../shared/models';
import { captureTextQuoteSelector } from '../shared/text-quote-anchor';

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

interface CardDomRefs {
  card: HTMLElement;
  title: HTMLElement;
  source: HTMLElement;
  desc: HTMLElement;
  context: HTMLElement;
  previewWrap: HTMLDetailsElement;
  previewPre: HTMLPreElement;
  sourcesWrap: HTMLElement;
  sourcesList: HTMLElement;
  noteBtn: HTMLButtonElement;
  knownBtn: HTMLButtonElement;
  depthPlainBtn: HTMLButtonElement;
  depthTechBtn: HTMLButtonElement;
}

export interface TermCardControllerDeps {
  getDefaultDepth: () => ExplanationDepth;
  getShowPromptPreview: () => boolean;
  getKnownTerms: () => Set<string>;
  getLookupCounts: () => Record<string, number>;
  resolveAnchor: (range: Range) => AnchorIdentity;
  onSaveLocalNote: (lookup: TermLookup, range: Range) => void;
  onMarkKnown: (term: string) => void;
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
  const left = Math.min(
    Math.max(VIEWPORT_MARGIN_PX, Math.round(anchorRect.left)),
    maxX
  );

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

export function createTermCardController(deps: TermCardControllerDeps) {
  let dom: CardDomRefs | null = null;
  let activeState: ActiveCardState | null = null;
  let requestSeq = 0;
  let streamPort: chrome.runtime.Port | null = null;

  const disconnectStreamPort = (): void => {
    try {
      streamPort?.disconnect();
    } catch {
      // Ignore disconnect errors.
    }
    streamPort = null;
  };

  const updateDepthButtons = (depth: ExplanationDepth): void => {
    if (!dom) return;
    dom.depthPlainBtn.classList.toggle('is-active', depth === 'plain');
    dom.depthPlainBtn.setAttribute('aria-selected', String(depth === 'plain'));
    dom.depthTechBtn.classList.toggle('is-active', depth === 'technical');
    dom.depthTechBtn.setAttribute('aria-selected', String(depth === 'technical'));
  };

  const hide = (): void => {
    activeState = null;
    disconnectStreamPort();
    if (dom) {
      dom.card.hidden = true;
    }
    CSS.highlights?.delete(TERM_HIGHLIGHT_ACTIVE_NAME);
  };

  const renderSources = (
    sources: TermSource[],
    term: string,
    contextSnippet: string,
    anchor: AnchorIdentity
  ): void => {
    if (!dom) return;
    dom.sourcesList.textContent = '';
    if (sources.length === 0) {
      dom.sourcesWrap.hidden = true;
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
        hide();
      });
      dom.sourcesList.append(chip);
    }
    dom.sourcesWrap.hidden = false;
  };

  const ensureStreamPort = (): chrome.runtime.Port => {
    if (streamPort) return streamPort;
    const port = chrome.runtime.connect({ name: 'term-stream' });
    streamPort = port;

    port.onMessage.addListener((rawMsg: unknown) => {
      const event = rawMsg as StreamPortEvent | undefined;
      if (!event || !activeState || event.requestId !== activeState.requestId || !dom) {
        return;
      }

      if (event.type === 'chunk') {
        if (dom.desc.classList.contains('is-loading')) {
          dom.desc.classList.remove('is-loading');
          dom.desc.textContent = '';
        }
        activeState.explanation += event.delta;
        dom.desc.textContent = activeState.explanation;
        positionCard(dom.card, activeState.range.getBoundingClientRect());
        return;
      }

      if (event.type === 'done') {
        dom.desc.classList.remove('is-loading');
        activeState.explanation = event.fullText || activeState.explanation;
        activeState.engine = event.engine;
        activeState.sources = event.sources ?? [];
        dom.desc.textContent = activeState.explanation;
        dom.source.textContent = formatEngineLabel(
          event.engine,
          event.cached,
          event.fallbackReason
        );
        if (event.fallbackReason) {
          dom.source.title = event.fallbackReason;
        } else {
          dom.source.removeAttribute('title');
        }
        if (deps.getShowPromptPreview() && event.promptPreview) {
          dom.previewPre.textContent = event.promptPreview;
          dom.previewWrap.hidden = false;
        } else {
          dom.previewWrap.hidden = true;
        }
        renderSources(
          event.sources ?? [],
          activeState.term,
          activeState.contextSnippet,
          activeState.anchor
        );
        positionCard(dom.card, activeState.range.getBoundingClientRect());
        return;
      }

      if (event.type === 'error') {
        dom.desc.classList.remove('is-loading');
        dom.source.textContent = '查询暂不可用';
        dom.desc.textContent =
          event.message || '后台服务异常，可直接点击「组内搜索深挖」。';
        positionCard(dom.card, activeState.range.getBoundingClientRect());
      }
    });

    port.onDisconnect.addListener(() => {
      if (streamPort === port) {
        streamPort = null;
      }
    });

    return port;
  };

  const showSavedNote = (lookup: TermLookup, range: Range): void => {
    if (!dom) return;
    const defaultDepth = deps.getDefaultDepth();
    const anchor = deps.resolveAnchor(range);
    activeState = {
      term: lookup.term,
      contextSnippet: lookup.contextSnippet,
      explanation: lookup.explanation,
      depth: defaultDepth,
      range,
      anchor,
      requestId: `saved-${++requestSeq}`,
      engine: lookup.engine,
      sources: lookup.sources,
    };
    dom.title.textContent = lookup.term;
    dom.source.textContent = `已保存注脚 · ${formatEngineLabel(lookup.engine, true)}`;
    dom.source.removeAttribute('title');
    dom.desc.classList.remove('is-loading');
    dom.desc.textContent = lookup.explanation;
    dom.context.textContent = lookup.contextSnippet || '当前未提取到段落语境。';
    dom.previewWrap.hidden = true;
    dom.noteBtn.disabled = true;
    dom.noteBtn.textContent = '已回标历史注脚';
    updateDepthButtons(defaultDepth);
    renderSources(lookup.sources ?? [], lookup.term, lookup.contextSnippet, anchor);

    if (
      CSS.highlights &&
      typeof Highlight === 'function' &&
      range.startContainer.isConnected
    ) {
      CSS.highlights.set(TERM_HIGHLIGHT_ACTIVE_NAME, new Highlight(range));
    }
    dom.card.hidden = false;
    positionCard(dom.card, range.getBoundingClientRect());
  };

  const show = (
    term: string,
    contextSnippet: string,
    range: Range,
    overrideDepth?: ExplanationDepth
  ): void => {
    if (!dom) return;

    const depth = overrideDepth ?? deps.getDefaultDepth();
    const anchor = deps.resolveAnchor(range);
    const previousRequestId = activeState?.requestId;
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
    const requestId = `req-${++requestSeq}`;
    activeState = {
      term,
      contextSnippet,
      explanation: '',
      depth,
      range,
      anchor,
      requestId,
    };

    dom.title.textContent = term;
    const priorCount = deps.getLookupCounts()[term.trim().toLowerCase()] ?? 0;
    dom.source.textContent =
      priorCount >= 2 ? `已查 ${priorCount} 次 · 盲区词 · 正在生成释义…` : '正在生成释义…';
    dom.source.removeAttribute('title');
    const isKnown = deps.getKnownTerms().has(term.trim().toLowerCase());
    dom.knownBtn.disabled = isKnown;
    dom.knownBtn.textContent = isKnown ? '已懂' : '已掌握';
    dom.desc.textContent = '正在连接推理槽位…';
    dom.desc.classList.add('is-loading');
    dom.context.textContent = contextSnippet || '当前未提取到段落语境。';
    dom.sourcesWrap.hidden = true;
    dom.previewWrap.hidden = true;
    dom.previewWrap.open = false;
    dom.noteBtn.disabled = false;
    dom.noteBtn.textContent = '记为本页注脚';
    updateDepthButtons(depth);

    if (
      CSS.highlights &&
      typeof Highlight === 'function' &&
      range.startContainer.isConnected
    ) {
      CSS.highlights.set(TERM_HIGHLIGHT_ACTIVE_NAME, new Highlight(range));
    }

    dom.card.hidden = false;
    positionCard(dom.card, range.getBoundingClientRect());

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
      dom.desc.classList.remove('is-loading');
      dom.source.textContent = '查询暂不可用';
      dom.desc.textContent = '后台服务连接中断，可直接点击「组内搜索深挖」。';
    }
  };

  const mount = (container: HTMLElement): HTMLElement => {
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
    closeBtn.addEventListener('click', hide);
    head.append(titleWrap, closeBtn);

    const depthRow = document.createElement('div');
    depthRow.className = 'tt-depth-row';
    depthRow.setAttribute('role', 'tablist');
    depthRow.setAttribute('aria-label', '解释档位');

    const depthPlainBtn = document.createElement('button');
    depthPlainBtn.type = 'button';
    depthPlainBtn.className = 'tt-depth-btn is-active';
    depthPlainBtn.setAttribute('role', 'tab');
    depthPlainBtn.setAttribute('aria-selected', 'true');
    depthPlainBtn.textContent = '通俗';
    depthPlainBtn.addEventListener('click', () => {
      if (!activeState || activeState.depth === 'plain') return;
      show(activeState.term, activeState.contextSnippet, activeState.range, 'plain');
    });

    const depthTechBtn = document.createElement('button');
    depthTechBtn.type = 'button';
    depthTechBtn.className = 'tt-depth-btn';
    depthTechBtn.setAttribute('role', 'tab');
    depthTechBtn.setAttribute('aria-selected', 'false');
    depthTechBtn.textContent = '专业';
    depthTechBtn.addEventListener('click', () => {
      if (!activeState || activeState.depth === 'technical') return;
      show(
        activeState.term,
        activeState.contextSnippet,
        activeState.range,
        'technical'
      );
    });
    depthRow.append(depthPlainBtn, depthTechBtn);

    const desc = document.createElement('p');
    desc.className = 'tt-desc';

    const ctxBox = document.createElement('div');
    ctxBox.className = 'tt-context';
    const ctxLabel = document.createElement('span');
    ctxLabel.className = 'tt-label';
    ctxLabel.textContent = '原文语境';
    const context = document.createElement('p');
    context.className = 'tt-context-text';
    ctxBox.append(ctxLabel, context);

    const previewWrap = document.createElement('details');
    previewWrap.className = 'tt-prompt-preview';
    previewWrap.hidden = true;
    const previewSummary = document.createElement('summary');
    previewSummary.textContent = '查看发给模型的最小上下文';
    const previewPre = document.createElement('pre');
    previewWrap.append(previewSummary, previewPre);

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
      if (!activeState) return;
      void chrome.runtime.sendMessage({
        type: 'TERM_SEARCH_OPEN',
        term: activeState.term,
        contextSnippet: activeState.contextSnippet,
        sourceUrl: activeState.anchor.canonicalUrl,
        sourceTitle: activeState.anchor.title,
        anchorScopeId: activeState.anchor.scopeId,
        isMultiTopicFeed: activeState.anchor.isMultiTopicFeed,
        mode: 'search',
      });
      hide();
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
      if (!activeState || !dom) return;
      const explanation =
        activeState.explanation || dom.desc.textContent || activeState.term;
      const selector = captureTextQuoteSelector(activeState.range, document.body);
      const savedRange = activeState.range.cloneRange();
      const savedLookup: TermLookup = {
        id: `local-${Date.now()}`,
        term: activeState.term,
        contextSnippet: activeState.contextSnippet,
        explanation,
        engine: activeState.engine ?? 'wiki_mdn',
        sources: activeState.sources,
        selector: selector ?? undefined,
        timestamp: Date.now(),
      };
      void chrome.runtime.sendMessage({
        type: 'TERM_NOTE_SAVE',
        term: activeState.term,
        contextSnippet: activeState.contextSnippet,
        explanation,
        url: activeState.anchor.canonicalUrl,
        title: activeState.anchor.title,
        engine: activeState.engine,
        sources: activeState.sources,
        selector: selector ?? undefined,
        anchorScopeId: activeState.anchor.scopeId,
        isMultiTopicFeed: activeState.anchor.isMultiTopicFeed,
      });
      deps.onSaveLocalNote(savedLookup, savedRange);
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
      if (!activeState) return;
      const term = activeState.term;
      deps.onMarkKnown(term);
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
      previewWrap,
      sourcesWrap,
      actions,
      secondaryRow
    );
    container.append(card);

    dom = {
      card,
      title,
      source,
      desc,
      context,
      previewWrap,
      previewPre,
      sourcesWrap,
      sourcesList,
      noteBtn,
      knownBtn,
      depthPlainBtn,
      depthTechBtn,
    };

    return card;
  };

  return {
    mount,
    show,
    showSavedNote,
    hide,
    isOpen: () => activeState !== null,
  };
}
