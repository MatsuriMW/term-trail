import {
  checkFileSchemeAccess,
  decodeBase64ToUint8Array,
  extractPdfTextFromBytes,
  isLocalFilePdf,
  isPdfUrl,
} from '../../adapters/pdf';
import { requestOriginPermission } from '../../ai/origin-permissions';
import {
  BuiltInNanoSessionManager,
  BuiltInSummarizerManager,
  checkNanoAvailability,
} from '../../ai/providers/builtin-nano';
import { getDb } from '../../shared/db';
import { exportTrailToMarkdown } from '../../shared/export-markdown';
import {
  BLIND_SPOT_THRESHOLD,
  exportBlindSpotsToFlashcardsMarkdown,
} from '../../shared/mastery';
import type {
  NanoBridgeRequest,
  NanoBridgeResponse,
  StreamPortEvent,
  SwToPanelMessage,
  TermLookupResult,
  TermMasteryEntry,
  ThoughtTrail,
  TrailChatStreamRequest,
  TrailChatTurn,
  TrailEdge,
  TrailNode,
} from '../../shared/models';
import {
  buildDisplayGraph,
  computeDagLayout,
  type DisplayEdge,
} from '../../shared/trail-graph';
import { searchTrails } from '../../shared/trail-search';
import { formatDwellMs } from '../../shared/url-utils';

const SETTINGS_KEY_HOVER = 'termTrailHoverPreview';
const SVG_NS = 'http://www.w3.org/2000/svg';

const trailSearchInputEl = document.getElementById('trail-search-input') as HTMLInputElement;
const searchMetaEl = document.getElementById('search-meta') as HTMLSpanElement;
const trailBarEl = document.getElementById('trail-bar') as HTMLDivElement;
const trailSelectEl = document.getElementById('trail-select') as HTMLSelectElement;
const nodeCountEl = document.getElementById('node-count') as HTMLSpanElement;
const viewControlsEl = document.getElementById('view-controls') as HTMLDivElement;
const graphFiltersEl = document.getElementById('graph-filters') as HTMLDivElement;
const viewOutlineBtnEl = document.getElementById('view-outline-btn') as HTMLButtonElement;
const viewGraphBtnEl = document.getElementById('view-graph-btn') as HTMLButtonElement;
const viewMasteryBtnEl = document.getElementById('view-mastery-btn') as HTMLButtonElement;
const masteryViewEl = document.getElementById('mastery-view') as HTMLElement;
const showKnownCheckboxEl = document.getElementById('show-known-checkbox') as HTMLInputElement;
const exportCardsBtnEl = document.getElementById('export-cards-btn') as HTMLButtonElement;
const masteryListEl = document.getElementById('mastery-list') as HTMLDivElement;
const foldSearchCheckboxEl = document.getElementById('fold-search-checkbox') as HTMLInputElement;
const hideBounceCheckboxEl = document.getElementById('hide-bounce-checkbox') as HTMLInputElement;
const renameBtnEl = document.getElementById('rename-btn') as HTMLButtonElement;
const renameFormEl = document.getElementById('rename-form') as HTMLFormElement;
const renameInputEl = document.getElementById('rename-input') as HTMLInputElement;
const renameCancelBtnEl = document.getElementById('rename-cancel-btn') as HTMLButtonElement;
const toggleHlBtnEl = document.getElementById('toggle-hl-btn') as HTMLButtonElement;
const optionsBtnEl = document.getElementById('options-btn') as HTMLButtonElement;
const nanoBannerEl = document.getElementById('nano-banner') as HTMLDivElement;
const nanoBannerTextEl = document.getElementById('nano-banner-text') as HTMLSpanElement;
const nanoDownloadBtnEl = document.getElementById('nano-download-btn') as HTMLButtonElement;

const pdfCardEl = document.getElementById('pdf-card') as HTMLElement;
const pdfMetaEl = document.getElementById('pdf-meta') as HTMLSpanElement;
const pdfStatusEl = document.getElementById('pdf-status') as HTMLParagraphElement;
const pdfActionsEl = document.getElementById('pdf-actions') as HTMLDivElement;
const pdfActionBtnEl = document.getElementById('pdf-action-btn') as HTMLButtonElement;
const pdfRecheckBtnEl = document.getElementById('pdf-recheck-btn') as HTMLButtonElement;
const pdfTermsEl = document.getElementById('pdf-terms') as HTMLDivElement;
const pdfLookupBoxEl = document.getElementById('pdf-lookup-box') as HTMLDivElement;
const pdfLookupTermEl = document.getElementById('pdf-lookup-term') as HTMLElement;
const pdfLookupDescEl = document.getElementById('pdf-lookup-desc') as HTMLParagraphElement;
const pdfLookupSearchBtnEl = document.getElementById('pdf-lookup-search-btn') as HTMLButtonElement;
const pdfPreviewEl = document.getElementById('pdf-preview') as HTMLDetailsElement;
const pdfPreviewPreEl = document.getElementById('pdf-preview-pre') as HTMLPreElement;

const emptyStateEl = document.getElementById('empty-state') as HTMLDivElement;
const outlineViewEl = document.getElementById('outline-view') as HTMLDivElement;
const hiddenSummaryEl = document.getElementById('hidden-summary') as HTMLDivElement;
const graphViewEl = document.getElementById('graph-view') as HTMLDivElement;
const graphScrollEl = document.getElementById('graph-scroll') as HTMLDivElement;

const askDrawerEl = document.getElementById('ask-drawer') as HTMLDetailsElement;
const askEngineHintEl = document.getElementById('ask-engine-hint') as HTMLSpanElement;
const askMessagesEl = document.getElementById('ask-messages') as HTMLDivElement;
const askFormEl = document.getElementById('ask-form') as HTMLFormElement;
const askInputEl = document.getElementById('ask-input') as HTMLInputElement;
const askSubmitBtnEl = document.getElementById('ask-submit-btn') as HTMLButtonElement;

const summaryBtnEl = document.getElementById('summary-btn') as HTMLButtonElement;
const exportBtnEl = document.getElementById('export-btn') as HTMLButtonElement;
const exportDrawerEl = document.getElementById('export-drawer') as HTMLElement;
const drawerTitleEl = document.getElementById('drawer-title') as HTMLElement;
const drawerMetaEl = document.getElementById('drawer-meta') as HTMLParagraphElement;
const exportPreEl = document.getElementById('export-pre') as HTMLPreElement;
const exportCloseBtnEl = document.getElementById('export-close-btn') as HTMLButtonElement;
const exportCopyBtnEl = document.getElementById('export-copy-btn') as HTMLButtonElement;
const exportDownloadBtnEl = document.getElementById('export-download-btn') as HTMLButtonElement;
const hoverCheckboxEl = document.getElementById('hover-preview-checkbox') as HTMLInputElement;
const toastEl = document.getElementById('toast') as HTMLParagraphElement;

let trails: ThoughtTrail[] = [];
let filteredTrails: ThoughtTrail[] = [];
let allNodesCache: TrailNode[] = [];
let allMasteryEntries: TermMasteryEntry[] = [];
let selectedTrailId = '';
let currentWindowId: number | undefined;
let activeTabId: number | undefined;
let activeTabUrl = '';
let activeTabTitle = '';
let panelView: 'outline' | 'graph' | 'mastery' = 'outline';
let foldSearch = true;
let hideBounce = true;
let showKnown = false;
let searchQuery = '';
let currentMarkdown = '';
let currentDrawerFilenameSuffix = '';
let currentNodes: TrailNode[] = [];
let currentEdges: TrailEdge[] = [];
let openTakeawayNodeId: string | null = null;
let toastTimer: number | null = null;

// Per-trail chat history kept in memory for responsive multi-turn Ask the Trail.
const chatHistoryByTrail = new Map<string, TrailChatTurn[]>();
let trailChatPort: chrome.runtime.Port | null = null;
let chatReqSeq = 0;
let activeSummaryReqId: string | null = null;
let activeAskReq: { requestId: string; trailId: string; bubbleEl: HTMLDivElement; text: string } | null = null;

// PDF state cache for active URL.
let lastPdfUrl = '';
let activePdfTerm = '';
let activePdfText = '';
let activePdfTabInfo: { url: string; title: string } = { url: '', title: '' };

function showToast(text: string): void {
  toastEl.textContent = text;
  toastEl.hidden = false;
  if (toastTimer !== null) window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    toastEl.hidden = true;
  }, 2000);
}

function getSelectedTrail(): ThoughtTrail | undefined {
  const pool = filteredTrails.length > 0 || searchQuery.trim() ? filteredTrails : trails;
  return pool.find((t) => t.id === selectedTrailId) ?? pool[0];
}

function renderTrailSelector(): void {
  const pool = searchQuery.trim() ? filteredTrails : trails;
  trailSelectEl.textContent = '';
  for (const trail of pool) {
    const opt = document.createElement('option');
    opt.value = trail.id;
    opt.textContent = trail.title;
    if (trail.id === selectedTrailId) opt.selected = true;
    trailSelectEl.append(opt);
  }
}

function renderHiddenSummary(stats: {
  foldedSearchCount: number;
  bounceHiddenCount: number;
}): void {
  const parts: string[] = [];
  if (stats.foldedSearchCount > 0) {
    parts.push(`已折叠 ${stats.foldedSearchCount} 个搜索中转页`);
  }
  if (stats.bounceHiddenCount > 0) {
    parts.push(`已隐藏 ${stats.bounceHiddenCount} 个短停留路过页`);
  }
  if (parts.length === 0) {
    hiddenSummaryEl.hidden = true;
    return;
  }
  hiddenSummaryEl.textContent = parts.join('，');
  hiddenSummaryEl.hidden = false;
}

function renderOutline(
  trail: ThoughtTrail,
  nodes: TrailNode[],
  edges: TrailEdge[]
): void {
  const display = buildDisplayGraph(trail, nodes, edges, {
    foldSearch,
    hideBounce,
    activeTabId,
  });
  const nodeById = new Map(display.visibleNodes.map((n) => [n.id, n]));
  const visited = new Set<string>();

  const buildBranch = (
    node: TrailNode,
    incomingEdge: DisplayEdge | null
  ): HTMLElement => {
    const isConvergence = visited.has(node.id);
    visited.add(node.id);

    const branch = document.createElement('div');
    branch.className = 'node-branch';

    if (incomingEdge) {
      const edgeRow = document.createElement('div');
      edgeRow.className = 'edge-label';
      if (incomingEdge.contextSnippet) {
        edgeRow.title = `原文语境：${incomingEdge.contextSnippet}`;
      }
      const verb = document.createElement('span');
      verb.className = 'edge-verb';
      verb.textContent = `${incomingEdge.verb}:`;
      const term = document.createElement('span');
      term.className = 'edge-term';
      term.textContent = incomingEdge.label;
      edgeRow.append(verb, term);
      branch.append(edgeRow);
    }

    const isCurrent = node.tabId !== undefined && node.tabId === activeTabId;
    const isClosed = node.tabId === undefined;

    const card = document.createElement('article');
    card.className = 'node-card';
    if (isCurrent) card.classList.add('is-current');
    if (isClosed) card.classList.add('is-closed');
    if (node.isSearchHub) card.classList.add('is-search-hub');

    card.addEventListener('click', (e) => {
      if ((e.target as Element | null)?.closest('button, form, input')) return;
      void chrome.runtime.sendMessage({
        type: 'PANEL_FOCUS_OR_RESTORE_NODE',
        trailId: trail.id,
        nodeId: node.id,
        windowId: currentWindowId,
      });
    });

    const title = document.createElement('p');
    title.className = 'node-title';
    title.textContent = node.title;

    const meta = document.createElement('div');
    meta.className = 'node-meta';
    const metaParts = [
      isCurrent ? '当前阅读' : isClosed ? '已关闭 · 点击恢复' : '组内打开',
      `停留 ${formatDwellMs(node.dwellMs)}`,
    ];
    if (node.isSearchHub) metaParts.push('搜索中转');
    if (isConvergence) metaParts.push('汇聚引用');
    for (const part of metaParts) {
      const span = document.createElement('span');
      span.textContent = part;
      meta.append(span);
    }

    card.append(title, meta);

    if (node.lookups.length > 0 || node.keyTakeaways.length > 0) {
      const subList = document.createElement('div');
      subList.className = 'node-sub-list';
      for (const lk of node.lookups) {
        const item = document.createElement('div');
        item.className = 'node-sub-item';
        const prefix = document.createTextNode(lk.selector ? '回标注脚 ' : '注脚 ');
        const strong = document.createElement('strong');
        strong.textContent = lk.term;
        item.append(prefix, strong);
        item.title = lk.explanation;
        subList.append(item);
      }
      for (const tk of node.keyTakeaways) {
        const item = document.createElement('div');
        item.className = 'node-sub-item node-takeaway';
        item.textContent = tk;
        subList.append(item);
      }
      card.append(subList);
    }

    if (isCurrent) {
      if (openTakeawayNodeId === node.id) {
        const form = document.createElement('form');
        form.className = 'takeaway-form';
        const input = document.createElement('input');
        input.type = 'text';
        input.className = 'text-input';
        input.placeholder = '记一句收获…';
        input.maxLength = 160;
        const submit = document.createElement('button');
        submit.type = 'submit';
        submit.className = 'mini-btn mini-btn-primary';
        submit.textContent = '记下';
        form.append(input, submit);
        form.addEventListener('submit', async (ev) => {
          ev.preventDefault();
          const text = input.value.trim();
          if (!text) return;
          openTakeawayNodeId = null;
          await chrome.runtime.sendMessage({
            type: 'PANEL_ADD_TAKEAWAY',
            trailId: trail.id,
            nodeId: node.id,
            text,
          });
          showToast('已记入收获');
        });
        card.append(form);
        queueMicrotask(() => input.focus());
      } else {
        const trigger = document.createElement('button');
        trigger.type = 'button';
        trigger.className = 'takeaway-trigger';
        trigger.textContent = '+ 摘录收获';
        trigger.addEventListener('click', () => {
          openTakeawayNodeId = node.id;
          renderOutline(trail, nodes, edges);
        });
        card.append(trigger);
      }
    }

    branch.append(card);

    if (!isConvergence) {
      const children = display.childrenByNode.get(node.id) ?? [];
      if (children.length > 0) {
        const childrenWrap = document.createElement('div');
        childrenWrap.className = 'node-children';
        for (const ch of children) {
          childrenWrap.append(buildBranch(ch.node, ch.edge));
        }
        branch.append(childrenWrap);
      }
    }

    return branch;
  };

  outlineViewEl.textContent = '';
  const root = nodeById.get(trail.rootNodeId);
  if (root) {
    outlineViewEl.append(buildBranch(root, null));
  }
  for (const node of display.visibleNodes) {
    if (!visited.has(node.id)) {
      outlineViewEl.append(buildBranch(node, null));
    }
  }

  renderHiddenSummary(display.hiddenStats);
}

function createSvgEl<K extends keyof SVGElementTagNameMap>(
  tag: K,
  attrs: Record<string, string | number>
): SVGElementTagNameMap[K] {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [key, value] of Object.entries(attrs)) {
    el.setAttribute(key, String(value));
  }
  return el;
}

function renderGraph(
  trail: ThoughtTrail,
  nodes: TrailNode[],
  edges: TrailEdge[]
): void {
  const display = buildDisplayGraph(trail, nodes, edges, {
    foldSearch,
    hideBounce,
    activeTabId,
  });
  const layout = computeDagLayout(
    display.visibleNodes,
    display.displayEdges,
    trail.rootNodeId,
    { minWidth: 328 }
  );

  const svg = createSvgEl('svg', {
    class: 'graph-svg',
    width: layout.width,
    height: layout.height,
    viewBox: `0 0 ${layout.width} ${layout.height}`,
    role: 'img',
    'aria-label': '思维链拓扑关系图',
  });

  const defs = createSvgEl('defs', {});
  const marker = createSvgEl('marker', {
    id: 'tt-arrow',
    viewBox: '0 0 8 8',
    refX: 7,
    refY: 4,
    markerWidth: 6,
    markerHeight: 6,
    orient: 'auto-start-reverse',
  });
  marker.append(
    createSvgEl('path', { d: 'M0,1 L7,4 L0,7 z', fill: 'rgba(36,82,122,0.65)' })
  );
  const markerConv = createSvgEl('marker', {
    id: 'tt-arrow-conv',
    viewBox: '0 0 8 8',
    refX: 7,
    refY: 4,
    markerWidth: 6,
    markerHeight: 6,
    orient: 'auto-start-reverse',
  });
  markerConv.append(
    createSvgEl('path', { d: 'M0,1 L7,4 L0,7 z', fill: 'rgba(159,57,37,0.78)' })
  );
  defs.append(marker, markerConv);
  svg.append(defs);

  for (const edgeItem of layout.edges) {
    const pathEl = createSvgEl('path', {
      d: edgeItem.path,
      fill: 'none',
      stroke: edgeItem.isConvergence
        ? 'rgba(159,57,37,0.62)'
        : 'rgba(36,82,122,0.48)',
      'stroke-width': edgeItem.isConvergence ? 1.75 : 1.35,
      'marker-end': edgeItem.isConvergence
        ? 'url(#tt-arrow-conv)'
        : 'url(#tt-arrow)',
    });
    const title = createSvgEl('title', {});
    title.textContent = `${edgeItem.edge.verb}: ${edgeItem.edge.label}`;
    pathEl.append(title);
    svg.append(pathEl);
  }

  for (const posNode of layout.nodes) {
    const isCurrent =
      posNode.node.tabId !== undefined && posNode.node.tabId === activeTabId;
    const isClosed = posNode.node.tabId === undefined;
    const fill = isCurrent ? '#e5eef6' : isClosed ? '#ece9e0' : '#ffffff';
    const stroke = isCurrent
      ? '#24527a'
      : isClosed
        ? '#7c848d'
        : 'rgba(36,82,122,0.48)';

    const g = createSvgEl('g', {
      class: 'graph-node',
      'data-node-id': posNode.node.id,
      style: 'cursor:pointer;',
    });

    const rectAttrs: Record<string, string | number> = {
      x: posNode.x,
      y: posNode.y,
      width: posNode.w,
      height: posNode.h,
      rx: 7,
      fill,
      stroke,
      'stroke-width': isCurrent ? 2 : 1.25,
    };
    if (posNode.node.isSearchHub) {
      rectAttrs['stroke-dasharray'] = '4 3';
    }
    const rect = createSvgEl('rect', rectAttrs);

    const maxChars = posNode.w >= 220 ? 16 : posNode.w >= 140 ? 9 : 7;
    const chars = Array.from(posNode.node.title);
    const shortTitle =
      chars.length > maxChars ? `${chars.slice(0, maxChars).join('')}…` : posNode.node.title;
    const text = createSvgEl('text', {
      x: posNode.x + posNode.w / 2,
      y: posNode.y + 26,
      'text-anchor': 'middle',
      'font-size': 12,
      'font-weight': isCurrent ? 600 : 500,
      fill: '#18222f',
    });
    text.textContent = shortTitle;

    const tip = createSvgEl('title', {});
    tip.textContent = `${posNode.node.title} (${isClosed ? '已关闭·点击恢复' : '点击跳转'})`;
    g.append(rect, text, tip);
    g.addEventListener('click', () => {
      void chrome.runtime.sendMessage({
        type: 'PANEL_FOCUS_OR_RESTORE_NODE',
        trailId: trail.id,
        nodeId: posNode.node.id,
        windowId: currentWindowId,
      });
    });
    svg.append(g);
  }

  graphScrollEl.textContent = '';
  graphScrollEl.append(svg);
  renderHiddenSummary(display.hiddenStats);
}

function renderMasteryView(): void {
  masteryListEl.textContent = '';
  const visible = allMasteryEntries.filter((entry) =>
    showKnown ? true : entry.status === 'learning'
  );
  if (visible.length === 0) {
    const empty = document.createElement('p');
    empty.className = 'mastery-empty';
    empty.textContent = showKnown
      ? '还没有查询过任何术语。'
      : '暂无待复习的盲区词。反复查阅同一术语（≥ 2 次）会自动沉淀在这里。';
    masteryListEl.append(empty);
    return;
  }

  for (const entry of visible) {
    const isKnown = entry.status === 'known';
    const isBlind = !isKnown && entry.lookupCount >= BLIND_SPOT_THRESHOLD;
    const row = document.createElement('article');
    row.className = 'mastery-item';
    if (isBlind) row.classList.add('is-blindspot');
    if (isKnown) row.classList.add('is-known');

    const info = document.createElement('div');
    info.className = 'mastery-info';
    const term = document.createElement('strong');
    term.className = 'mastery-term';
    term.textContent = entry.term;
    const meta = document.createElement('span');
    meta.className = 'mastery-meta';
    meta.textContent = isKnown
      ? `已懂 · 历史查阅 ${entry.lookupCount} 次`
      : isBlind
        ? `盲区词 · 已查 ${entry.lookupCount} 次`
        : `学习中 · 已查 ${entry.lookupCount} 次`;
    info.append(term, meta);

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'mini-btn';
    btn.textContent = isKnown ? '恢复学习' : '标为已懂';
    btn.addEventListener('click', async () => {
      await chrome.runtime.sendMessage({
        type: 'TERM_MASTERY_SET',
        term: entry.term,
        status: isKnown ? 'learning' : 'known',
      });
      await refreshAll();
      showToast(isKnown ? '已恢复标注' : '已标记为已懂并静默高亮');
    });

    row.append(info, btn);
    masteryListEl.append(row);
  }
}

function renderActiveView(trail?: ThoughtTrail): void {
  viewOutlineBtnEl.classList.toggle('is-active', panelView === 'outline');
  viewOutlineBtnEl.setAttribute('aria-selected', String(panelView === 'outline'));
  viewGraphBtnEl.classList.toggle('is-active', panelView === 'graph');
  viewGraphBtnEl.setAttribute('aria-selected', String(panelView === 'graph'));
  viewMasteryBtnEl.classList.toggle('is-active', panelView === 'mastery');
  viewMasteryBtnEl.setAttribute('aria-selected', String(panelView === 'mastery'));

  graphFiltersEl.hidden = panelView === 'mastery';
  outlineViewEl.hidden = panelView !== 'outline' || !trail;
  graphViewEl.hidden = panelView !== 'graph' || !trail;
  masteryViewEl.hidden = panelView !== 'mastery';
  if (panelView === 'mastery') {
    hiddenSummaryEl.hidden = true;
    renderMasteryView();
    return;
  }
  if (!trail) {
    hiddenSummaryEl.hidden = true;
    return;
  }

  if (panelView === 'outline') {
    renderOutline(trail, currentNodes, currentEdges);
  } else {
    renderGraph(trail, currentNodes, currentEdges);
  }
}

function renderChatHistory(trailId: string): void {
  const history = chatHistoryByTrail.get(trailId) ?? [];
  askMessagesEl.textContent = '';
  if (history.length === 0) {
    const empty = document.createElement('p');
    empty.className = 'ask-empty';
    empty.textContent = '基于当前思维链内页面的摘要、注脚与收获提问。';
    askMessagesEl.append(empty);
    return;
  }
  for (const turn of history) {
    const bubble = document.createElement('div');
    bubble.className = `ask-msg ${turn.role === 'user' ? 'is-user' : 'is-assistant'}`;
    bubble.textContent = turn.content;
    askMessagesEl.append(bubble);
  }
  askMessagesEl.scrollTop = askMessagesEl.scrollHeight;
}

function ensureTrailChatPort(): chrome.runtime.Port {
  if (trailChatPort) return trailChatPort;
  const port = chrome.runtime.connect({ name: 'trail-chat-stream' });
  trailChatPort = port;

  port.onMessage.addListener((rawMsg: unknown) => {
    const ev = rawMsg as StreamPortEvent | undefined;
    if (!ev || typeof ev !== 'object') return;

    if (activeSummaryReqId && ev.requestId === activeSummaryReqId) {
      if (ev.type === 'chunk') {
        currentMarkdown += ev.delta;
        exportPreEl.textContent = currentMarkdown;
      } else if (ev.type === 'done') {
        const replacedPartial =
          Boolean(ev.fallbackReason) &&
          Boolean(currentMarkdown) &&
          Boolean(ev.fullText) &&
          ev.fullText !== currentMarkdown;
        currentMarkdown = ev.fullText || currentMarkdown;
        exportPreEl.textContent = currentMarkdown;
        drawerMetaEl.hidden = false;
        drawerMetaEl.textContent = replacedPartial
          ? `来源：${ev.engine ?? 'local'} · 流式中断，已替换为本地结果（${ev.fallbackReason}）`
          : ev.fallbackReason
            ? `来源：${ev.engine ?? 'local'} · ${ev.fallbackReason}`
            : `来源：${ev.engine ?? 'byok'} · 已生成收敛报告`;
        activeSummaryReqId = null;
      } else if (ev.type === 'error') {
        drawerMetaEl.hidden = false;
        drawerMetaEl.textContent = `生成失败：${ev.message}`;
        activeSummaryReqId = null;
      }
      return;
    }

    if (activeAskReq && ev.requestId === activeAskReq.requestId) {
      if (ev.type === 'chunk') {
        activeAskReq.text += ev.delta;
        activeAskReq.bubbleEl.textContent = activeAskReq.text;
        askMessagesEl.scrollTop = askMessagesEl.scrollHeight;
      } else if (ev.type === 'done') {
        const replacedPartial =
          Boolean(ev.fallbackReason) &&
          Boolean(activeAskReq.text) &&
          Boolean(ev.fullText) &&
          ev.fullText !== activeAskReq.text;
        const answer = ev.fullText || activeAskReq.text || '（无回答内容）';
        activeAskReq.bubbleEl.textContent = replacedPartial
          ? `（流式中断，已替换为本地结果）\n${answer}`
          : answer;
        askEngineHintEl.textContent =
          ev.engine === 'byok'
            ? 'BYOK'
            : ev.engine === 'gemini_nano'
              ? 'Nano'
              : replacedPartial
                ? '本地回退'
                : '本地检索';
        const history = chatHistoryByTrail.get(activeAskReq.trailId) ?? [];
        history.push({ role: 'assistant', content: answer });
        chatHistoryByTrail.set(activeAskReq.trailId, history);
        askSubmitBtnEl.disabled = false;
        activeAskReq = null;
      } else if (ev.type === 'error') {
        activeAskReq.bubbleEl.textContent = `问答失败：${ev.message}`;
        askSubmitBtnEl.disabled = false;
        activeAskReq = null;
      }
    }
  });

  port.onDisconnect.addListener(() => {
    if (trailChatPort === port) trailChatPort = null;
    if (activeAskReq) {
      askSubmitBtnEl.disabled = false;
      activeAskReq = null;
    }
    activeSummaryReqId = null;
  });

  return port;
}

async function lookupPdfTerm(term: string): Promise<void> {
  activePdfTerm = term;
  pdfLookupTermEl.textContent = term;
  pdfLookupDescEl.textContent = '正在查询释义…';
  pdfLookupBoxEl.hidden = false;

  const idx = activePdfText.toLowerCase().indexOf(term.toLowerCase());
  const snippet =
    idx >= 0
      ? activePdfText.slice(Math.max(0, idx - 60), Math.min(activePdfText.length, idx + 140)).trim()
      : activePdfText.slice(0, 200).trim();

  try {
    const resp = (await chrome.runtime.sendMessage({
      type: 'TERM_LOOKUP_REQUEST',
      term,
      contextSnippet: snippet,
      url: activePdfTabInfo.url,
      title: activePdfTabInfo.title,
    })) as { ok?: boolean; result?: TermLookupResult; error?: string };
    if (resp?.ok && resp.result) {
      pdfLookupDescEl.textContent = resp.result.explanation;
    } else {
      pdfLookupDescEl.textContent = resp?.error ?? '暂未获取到释义，可点击「组内深挖」。';
    }
  } catch {
    pdfLookupDescEl.textContent = '查询异常，可点击「组内深挖」。';
  }
}

async function extractAndRenderPdf(url: string, title: string): Promise<void> {
  pdfStatusEl.textContent = '正在读取 PDF 字节并调用本地 worker 解析文本层…';
  pdfActionsEl.hidden = true;
  pdfTermsEl.hidden = true;
  pdfLookupBoxEl.hidden = true;
  pdfPreviewEl.hidden = true;

  const resp = (await chrome.runtime.sendMessage({
    type: 'PDF_FETCH_BYTES',
    url,
  })) as {
    ok?: boolean;
    base64?: string;
    needsPermission?: boolean;
    error?: string;
  };

  if (!resp?.ok || !resp.base64) {
    pdfStatusEl.textContent = resp?.error ?? '无法读取 PDF 内容。';
    if (resp?.needsPermission) {
      pdfActionBtnEl.textContent = '授权当前域名并解析 PDF';
      pdfActionBtnEl.hidden = false;
      pdfRecheckBtnEl.hidden = true;
      pdfActionsEl.hidden = false;
    }
    return;
  }

  try {
    const bytes = decodeBase64ToUint8Array(resp.base64);
    const extracted = await extractPdfTextFromBytes(bytes, { maxPages: 12 });
    activePdfText = extracted.fullText;
    activePdfTabInfo = { url, title };
    pdfMetaEl.textContent = `${extracted.extractedPages}/${extracted.pageCount} 页`;

    if (!extracted.fullText) {
      pdfStatusEl.textContent = '该 PDF 未检测到可复制文本层（可能为纯扫描图片）。';
      return;
    }

    pdfStatusEl.textContent = '已提取文本层（本地 pdf.worker.min.mjs，零外链）。点击术语即可查词：';
    pdfTermsEl.textContent = '';
    for (const term of extracted.candidateTerms) {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'pdf-term-chip';
      chip.textContent = term;
      chip.addEventListener('click', () => {
        void lookupPdfTerm(term);
      });
      pdfTermsEl.append(chip);
    }
    pdfTermsEl.hidden = extracted.candidateTerms.length === 0;
    pdfPreviewPreEl.textContent = extracted.fullText.slice(0, 2400);
    pdfPreviewEl.hidden = false;

    void chrome.runtime
      .sendMessage({
        type: 'PANEL_STORE_PAGE_SUMMARY',
        url,
        summary: extracted.fullText.slice(0, 1200),
      })
      .catch(() => {});
  } catch (err) {
    pdfStatusEl.textContent = `PDF 文本层解析失败：${err instanceof Error ? err.message : String(err)}`;
  }
}

async function refreshPdfCard(url: string, title: string): Promise<void> {
  if (!isPdfUrl(url)) {
    lastPdfUrl = '';
    pdfCardEl.hidden = true;
    return;
  }
  pdfCardEl.hidden = false;
  if (url === lastPdfUrl) return;
  lastPdfUrl = url;
  activePdfTabInfo = { url, title };
  pdfTermsEl.hidden = true;
  pdfLookupBoxEl.hidden = true;
  pdfPreviewEl.hidden = true;
  pdfMetaEl.textContent = '';

  if (isLocalFilePdf(url)) {
    const allowed = await checkFileSchemeAccess();
    if (!allowed) {
      pdfStatusEl.textContent =
        '当前为本地 file:// PDF，尚未开启读取权限。请打开 chrome://extensions → Term Trail「详情」→ 开启「允许访问文件网址」，然后点击重新检测。';
      pdfActionBtnEl.hidden = true;
      pdfRecheckBtnEl.hidden = false;
      pdfActionsEl.hidden = false;
      return;
    }
    await extractAndRenderPdf(url, title);
    return;
  }

  // Remote PDF: try reading (SW enforces optional_host_permissions).
  await extractAndRenderPdf(url, title);
}

pdfActionBtnEl.addEventListener('click', async () => {
  if (!activeTabUrl) return;
  try {
    const granted = await requestOriginPermission(activeTabUrl);
    if (!granted) {
      showToast('未授予该域名读取权限');
      return;
    }
    lastPdfUrl = '';
    await refreshPdfCard(activeTabUrl, activeTabTitle);
  } catch (err) {
    showToast(err instanceof Error ? err.message : '授权失败');
  }
});

pdfRecheckBtnEl.addEventListener('click', () => {
  lastPdfUrl = '';
  void refreshPdfCard(activeTabUrl, activeTabTitle);
});

pdfLookupSearchBtnEl.addEventListener('click', () => {
  if (!activePdfTerm || !activePdfTabInfo.url) return;
  void chrome.runtime.sendMessage({
    type: 'TERM_SEARCH_OPEN',
    term: activePdfTerm,
    contextSnippet: activePdfText.slice(0, 200),
    sourceUrl: activePdfTabInfo.url,
    sourceTitle: activePdfTabInfo.title || 'PDF 文档',
    mode: 'search',
  });
});

async function refreshAll(): Promise<void> {
  const db = getDb();
  const tabQuery: chrome.tabs.QueryInfo =
    currentWindowId !== undefined
      ? { active: true, windowId: currentWindowId }
      : { active: true, currentWindow: true };
  const [tabs, allTrails, allNodes, masteryEntries] = await Promise.all([
    chrome.tabs.query(tabQuery),
    db.trails.orderBy('updatedAt').reverse().toArray(),
    db.nodes.toArray(),
    db.termMastery.orderBy('lookupCount').reverse().toArray(),
  ]);
  const activeTab = tabs[0];
  activeTabId = activeTab?.id;
  activeTabUrl = activeTab?.url ?? '';
  activeTabTitle = activeTab?.title ?? '';
  trails = allTrails;
  allNodesCache = allNodes;
  allMasteryEntries = masteryEntries;

  const searchHits = searchTrails(searchQuery, trails, allNodesCache);
  filteredTrails = searchHits.map((h) => h.trail);
  if (searchQuery.trim()) {
    searchMetaEl.hidden = false;
    searchMetaEl.textContent = `${filteredTrails.length} 条`;
  } else {
    searchMetaEl.hidden = true;
  }

  void refreshPdfCard(activeTabUrl, activeTabTitle);

  const pool = searchQuery.trim() ? filteredTrails : trails;
  if (pool.length === 0) {
    selectedTrailId = '';
    currentNodes = [];
    currentEdges = [];
    trailBarEl.hidden = true;
    viewControlsEl.hidden = false;
    renameBtnEl.hidden = true;
    renameFormEl.hidden = true;
    emptyStateEl.hidden = panelView === 'mastery';
    askDrawerEl.hidden = true;
    summaryBtnEl.disabled = true;
    exportBtnEl.disabled = true;
    renderActiveView(undefined);
    return;
  }

  if (!pool.some((t) => t.id === selectedTrailId)) {
    selectedTrailId = pool[0]?.id ?? '';
  }

  const trail = getSelectedTrail();
  if (!trail) return;

  const [nodes, edges] = await Promise.all([
    db.nodes.where('trailId').equals(trail.id).toArray(),
    db.edges.where('trailId').equals(trail.id).toArray(),
  ]);
  currentNodes = nodes;
  currentEdges = edges;

  trailBarEl.hidden = false;
  viewControlsEl.hidden = false;
  renameBtnEl.hidden = false;
  emptyStateEl.hidden = true;
  askDrawerEl.hidden = false;
  summaryBtnEl.disabled = false;
  exportBtnEl.disabled = false;
  nodeCountEl.textContent = `${nodes.length} 节点`;

  renderTrailSelector();
  renderActiveView(trail);
  if (!activeAskReq) {
    renderChatHistory(trail.id);
  }
}

trailSearchInputEl.addEventListener('input', () => {
  searchQuery = trailSearchInputEl.value;
  void refreshAll();
});

trailSelectEl.addEventListener('change', () => {
  selectedTrailId = trailSelectEl.value;
  openTakeawayNodeId = null;
  void refreshAll();
});

viewOutlineBtnEl.addEventListener('click', () => {
  panelView = 'outline';
  renderActiveView(getSelectedTrail());
});

viewGraphBtnEl.addEventListener('click', () => {
  panelView = 'graph';
  renderActiveView(getSelectedTrail());
});

viewMasteryBtnEl.addEventListener('click', () => {
  panelView = 'mastery';
  emptyStateEl.hidden = true;
  renderActiveView(getSelectedTrail());
});

showKnownCheckboxEl.addEventListener('change', () => {
  showKnown = showKnownCheckboxEl.checked;
  renderMasteryView();
});

exportCardsBtnEl.addEventListener('click', async () => {
  const cacheEntries = await getDb().termCache.toArray();
  currentMarkdown = exportBlindSpotsToFlashcardsMarkdown(
    allMasteryEntries,
    allNodesCache,
    cacheEntries
  );
  activeSummaryReqId = null;
  currentDrawerFilenameSuffix = '-flashcards';
  drawerTitleEl.textContent = '认知盲区复习卡草稿';
  drawerMetaEl.hidden = false;
  drawerMetaEl.textContent = '可直接复制粘贴至 Obsidian 或 Anki';
  exportPreEl.textContent = currentMarkdown;
  exportDrawerEl.hidden = false;
});

foldSearchCheckboxEl.addEventListener('change', () => {
  foldSearch = foldSearchCheckboxEl.checked;
  const trail = getSelectedTrail();
  if (trail) renderActiveView(trail);
});

hideBounceCheckboxEl.addEventListener('change', () => {
  hideBounce = hideBounceCheckboxEl.checked;
  const trail = getSelectedTrail();
  if (trail) renderActiveView(trail);
});

renameBtnEl.addEventListener('click', () => {
  const trail = getSelectedTrail();
  if (!trail) return;
  renameInputEl.value = trail.title;
  renameFormEl.hidden = false;
  renameInputEl.focus();
  renameInputEl.select();
});

renameCancelBtnEl.addEventListener('click', () => {
  renameFormEl.hidden = true;
});

renameFormEl.addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const trail = getSelectedTrail();
  const nextTitle = renameInputEl.value.trim();
  if (!trail || !nextTitle) return;
  renameFormEl.hidden = true;
  await chrome.runtime.sendMessage({
    type: 'PANEL_RENAME_TRAIL',
    trailId: trail.id,
    title: nextTitle,
  });
  showToast('已更新标题与 Tab Group');
  await refreshAll();
});

toggleHlBtnEl.addEventListener('click', async () => {
  await chrome.runtime.sendMessage({
    type: 'PANEL_TOGGLE_HIGHLIGHTS',
    windowId: currentWindowId,
  });
  showToast('已切换当前页高亮');
});

optionsBtnEl.addEventListener('click', () => {
  void chrome.runtime.openOptionsPage();
});

const nanoManager = new BuiltInNanoSessionManager();
const summarizerManager = new BuiltInSummarizerManager();
let nanoBridgePort: chrome.runtime.Port | null = null;

function connectNanoBridge(): void {
  try {
    const port = chrome.runtime.connect({ name: 'nano-window-bridge' });
    nanoBridgePort = port;
    port.onMessage.addListener((rawMsg: unknown) => {
      const req = rawMsg as NanoBridgeRequest | undefined;
      if (!req || typeof req !== 'object') return;

      const send = (payload: NanoBridgeResponse): void => {
        try {
          port.postMessage(payload);
        } catch {
          // Port closed; ignore.
        }
      };

      if (req.type === 'NANO_BRIDGE_SUMMARIZE') {
        void summarizerManager
          .summarizeKeyPoints(req.text, req.context)
          .then((fullText) =>
            send({ type: 'done', requestId: req.requestId, fullText })
          )
          .catch((err: unknown) =>
            send({
              type: 'error',
              requestId: req.requestId,
              message: err instanceof Error ? err.message : String(err),
            })
          );
        return;
      }

      if (req.type === 'NANO_BRIDGE_PROMPT') {
        void nanoManager
          .promptStream({
            systemPrompt: req.systemPrompt,
            userPrompt: req.userPrompt,
            responseConstraint: req.responseConstraint,
            onChunk: (delta) =>
              send({ type: 'chunk', requestId: req.requestId, delta }),
          })
          .then((res) =>
            send({ type: 'done', requestId: req.requestId, fullText: res.fullText })
          )
          .catch((err: unknown) =>
            send({
              type: 'error',
              requestId: req.requestId,
              message: err instanceof Error ? err.message : String(err),
            })
          );
      }
    });
    port.onDisconnect.addListener(() => {
      if (nanoBridgePort === port) nanoBridgePort = null;
    });
  } catch {
    nanoBridgePort = null;
  }
}

async function refreshNanoBanner(): Promise<void> {
  const state = await checkNanoAvailability(2000);
  if (state === 'downloadable') {
    nanoBannerTextEl.textContent = '端侧 Gemini Nano 可下载';
    nanoDownloadBtnEl.hidden = false;
    nanoDownloadBtnEl.disabled = false;
    nanoDownloadBtnEl.textContent = '下载模型';
    nanoBannerEl.hidden = false;
  } else if (state === 'downloading') {
    nanoBannerTextEl.textContent = 'Gemini Nano 正在下载…';
    nanoDownloadBtnEl.hidden = true;
    nanoBannerEl.hidden = false;
  } else {
    nanoBannerEl.hidden = true;
  }
}

nanoDownloadBtnEl.addEventListener('click', async () => {
  nanoDownloadBtnEl.disabled = true;
  nanoDownloadBtnEl.textContent = '准备中…';
  try {
    const ok = await nanoManager.downloadWithGesture((percent) => {
      nanoBannerTextEl.textContent = `Gemini Nano 下载 ${percent}%`;
    });
    if (ok) {
      nanoBannerEl.hidden = true;
      showToast('Gemini Nano 已就绪');
    } else {
      nanoDownloadBtnEl.disabled = false;
      nanoDownloadBtnEl.textContent = '下载模型';
      showToast('当前环境不支持端侧下载');
    }
  } catch {
    nanoDownloadBtnEl.disabled = false;
    nanoDownloadBtnEl.textContent = '重试下载';
    nanoBannerTextEl.textContent = '下载失败，请检查磁盘与网络';
  }
});

window.addEventListener('unload', () => {
  nanoManager.dispose();
  summarizerManager.dispose();
});

summaryBtnEl.addEventListener('click', () => {
  const trail = getSelectedTrail();
  if (!trail) return;
  const requestId = `sum-${++chatReqSeq}`;
  activeSummaryReqId = requestId;
  currentMarkdown = '';
  currentDrawerFilenameSuffix = '-summary';
  drawerTitleEl.textContent = 'AI 收敛总结';
  drawerMetaEl.hidden = false;
  drawerMetaEl.textContent = '正在生成因果脉络、未解悬念与 Obsidian 双链…';
  exportPreEl.textContent = '';
  exportDrawerEl.hidden = false;

  const port = ensureTrailChatPort();
  const req: TrailChatStreamRequest = {
    type: 'TRAIL_SUMMARY_REQUEST',
    requestId,
    trailId: trail.id,
  };
  port.postMessage(req);
});

askFormEl.addEventListener('submit', (ev) => {
  ev.preventDefault();
  const trail = getSelectedTrail();
  const question = askInputEl.value.trim();
  if (!trail || !question || activeAskReq) return;

  askInputEl.value = '';
  askDrawerEl.open = true;
  askSubmitBtnEl.disabled = true;

  const history = chatHistoryByTrail.get(trail.id) ?? [];
  const historyForReq = history.slice(-4);
  history.push({ role: 'user', content: question });
  chatHistoryByTrail.set(trail.id, history);
  renderChatHistory(trail.id);

  const bubble = document.createElement('div');
  bubble.className = 'ask-msg is-assistant';
  bubble.textContent = '正在检索当前思维链…';
  askMessagesEl.append(bubble);
  askMessagesEl.scrollTop = askMessagesEl.scrollHeight;

  const requestId = `ask-${++chatReqSeq}`;
  activeAskReq = { requestId, trailId: trail.id, bubbleEl: bubble, text: '' };

  const port = ensureTrailChatPort();
  const req: TrailChatStreamRequest = {
    type: 'TRAIL_ASK_REQUEST',
    requestId,
    trailId: trail.id,
    question,
    history: historyForReq,
  };
  port.postMessage(req);
});

exportBtnEl.addEventListener('click', () => {
  const trail = getSelectedTrail();
  if (!trail) return;
  activeSummaryReqId = null;
  currentDrawerFilenameSuffix = '';
  drawerTitleEl.textContent = 'Markdown 导出预览';
  drawerMetaEl.hidden = true;
  currentMarkdown = exportTrailToMarkdown(trail, currentNodes, currentEdges);
  exportPreEl.textContent = currentMarkdown;
  exportDrawerEl.hidden = false;
});

exportCloseBtnEl.addEventListener('click', () => {
  activeSummaryReqId = null;
  exportDrawerEl.hidden = true;
});

exportCopyBtnEl.addEventListener('click', async () => {
  if (!currentMarkdown) return;
  await navigator.clipboard.writeText(currentMarkdown);
  showToast('已复制到剪贴板');
});

exportDownloadBtnEl.addEventListener('click', () => {
  const trail = getSelectedTrail();
  if (!trail || !currentMarkdown) return;
  const safeName =
    trail.title.replace(/[\\/:*?"<>|\s]+/g, '-').replace(/^-+|-+$/g, '') ||
    'term-trail';
  const blob = new Blob([currentMarkdown], {
    type: 'text/markdown;charset=utf-8',
  });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `${safeName}${currentDrawerFilenameSuffix}.md`;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  showToast('已触发下载 .md');
});

hoverCheckboxEl.addEventListener('change', async () => {
  const enabled = hoverCheckboxEl.checked;
  await chrome.storage.local.set({ [SETTINGS_KEY_HOVER]: enabled });
  const tabs = await chrome.tabs.query({});
  for (const tab of tabs) {
    if (tab.id !== undefined) {
      void chrome.tabs
        .sendMessage(tab.id, { type: 'SETTINGS_UPDATED', hoverPreview: enabled })
        .catch(() => {});
    }
  }
  showToast(enabled ? '已开启 450ms 悬停预览' : '已恢复默认轻点触发');
});

chrome.runtime.onMessage.addListener((rawMsg: unknown) => {
  const msg = rawMsg as SwToPanelMessage | undefined;
  if (!msg || typeof msg !== 'object') return;
  if (msg.type === 'TRAIL_UPDATED' || msg.type === 'MASTERY_UPDATED') {
    void refreshAll();
  } else if (msg.type === 'ACTIVE_TAB_CHANGED') {
    if (
      msg.windowId !== undefined &&
      currentWindowId !== undefined &&
      msg.windowId !== currentWindowId
    ) {
      return;
    }
    activeTabId = msg.tabId;
    void refreshAll();
  }
});

async function init(): Promise<void> {
  try {
    if (typeof chrome.windows?.getCurrent === 'function') {
      const win = await chrome.windows.getCurrent();
      currentWindowId = win.id;
    }
  } catch {
    currentWindowId = undefined;
  }
  try {
    const stored = await chrome.storage.local.get(SETTINGS_KEY_HOVER);
    hoverCheckboxEl.checked = Boolean(stored[SETTINGS_KEY_HOVER]);
  } catch {
    hoverCheckboxEl.checked = false;
  }
  connectNanoBridge();
  await Promise.all([refreshAll(), refreshNanoBanner()]);
}

void init();
