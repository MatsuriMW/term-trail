import {
  SETTINGS_KEY_HOVER,
  SETTINGS_KEY_SELECTION_POPUP,
} from '../../shared/constants';
import { getDb } from '../../shared/db';
import { exportTrailToMarkdown } from '../../shared/export-markdown';
import { exportBlindSpotsToFlashcardsMarkdown } from '../../shared/mastery';
import type {
  StreamPortEvent,
  SwToPanelMessage,
  TermMasteryEntry,
  ThoughtTrail,
  TrailChatStreamRequest,
  TrailChatTurn,
  TrailEdge,
  TrailNode,
} from '../../shared/models';
import { searchTrails } from '../../shared/trail-search';
import { renderGraphView } from '../../sidepanel/graph-view';
import { renderMasteryView } from '../../sidepanel/mastery-view';
import { createNanoBridgeController } from '../../sidepanel/nano-bridge';
import { renderOutlineView } from '../../sidepanel/outline-view';
import { createPdfPanelController } from '../../sidepanel/pdf-panel';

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
const selectionCheckboxEl = document.getElementById('selection-popup-checkbox') as HTMLInputElement;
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

const chatHistoryByTrail = new Map<string, TrailChatTurn[]>();
let trailChatPort: chrome.runtime.Port | null = null;
let chatReqSeq = 0;
let activeSummaryReqId: string | null = null;
let activeAskReq: {
  requestId: string;
  trailId: string;
  bubbleEl: HTMLDivElement;
  text: string;
} | null = null;

function showToast(text: string): void {
  toastEl.textContent = text;
  toastEl.hidden = false;
  if (toastTimer !== null) window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    toastEl.hidden = true;
  }, 2000);
}

const nanoBridge = createNanoBridgeController({
  bannerEl: document.getElementById('nano-banner') as HTMLDivElement,
  bannerTextEl: document.getElementById('nano-banner-text') as HTMLSpanElement,
  downloadBtnEl: document.getElementById('nano-download-btn') as HTMLButtonElement,
  showToast,
});

const pdfPanel = createPdfPanelController({
  cardEl: document.getElementById('pdf-card') as HTMLElement,
  metaEl: document.getElementById('pdf-meta') as HTMLSpanElement,
  statusEl: document.getElementById('pdf-status') as HTMLParagraphElement,
  actionsEl: document.getElementById('pdf-actions') as HTMLDivElement,
  actionBtnEl: document.getElementById('pdf-action-btn') as HTMLButtonElement,
  recheckBtnEl: document.getElementById('pdf-recheck-btn') as HTMLButtonElement,
  termsEl: document.getElementById('pdf-terms') as HTMLDivElement,
  lookupBoxEl: document.getElementById('pdf-lookup-box') as HTMLDivElement,
  lookupTermEl: document.getElementById('pdf-lookup-term') as HTMLElement,
  lookupDescEl: document.getElementById('pdf-lookup-desc') as HTMLParagraphElement,
  lookupSearchBtnEl: document.getElementById('pdf-lookup-search-btn') as HTMLButtonElement,
  previewEl: document.getElementById('pdf-preview') as HTMLDetailsElement,
  previewPreEl: document.getElementById('pdf-preview-pre') as HTMLPreElement,
  getActiveTab: () => ({
    url: activeTabUrl,
    title: activeTabTitle,
    windowId: currentWindowId,
  }),
  showToast,
});

function getSelectedTrail(): ThoughtTrail | undefined {
  const pool =
    filteredTrails.length > 0 || searchQuery.trim() ? filteredTrails : trails;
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
    renderMasteryView({
      container: masteryListEl,
      entries: allMasteryEntries,
      showKnown,
      onUpdated: refreshAll,
      showToast,
    });
    return;
  }
  if (!trail) {
    hiddenSummaryEl.hidden = true;
    return;
  }

  if (panelView === 'outline') {
    renderOutlineView({
      container: outlineViewEl,
      trail,
      nodes: currentNodes,
      edges: currentEdges,
      foldSearch,
      hideBounce,
      activeTabId,
      currentWindowId,
      openTakeawayNodeId,
      onSetOpenTakeawayNodeId: (id) => {
        openTakeawayNodeId = id;
      },
      onHiddenSummary: renderHiddenSummary,
      showToast,
    });
  } else {
    renderGraphView({
      container: graphScrollEl,
      trail,
      nodes: currentNodes,
      edges: currentEdges,
      foldSearch,
      hideBounce,
      activeTabId,
      currentWindowId,
      onHiddenSummary: renderHiddenSummary,
    });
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

  void pdfPanel.refresh(activeTabUrl, activeTabTitle);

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

pdfPanel.bindEvents();
nanoBridge.bindEvents();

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
  renderActiveView(getSelectedTrail());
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
selectionCheckboxEl.addEventListener('change', async () => {
  const enabled = selectionCheckboxEl.checked;
  await chrome.storage.local.set({ [SETTINGS_KEY_SELECTION_POPUP]: enabled });
  const tabs = await chrome.tabs.query({});
  for (const tab of tabs) {
    if (tab.id !== undefined) {
      void chrome.tabs
        .sendMessage(tab.id, { type: 'SETTINGS_UPDATED', selectionPopup: enabled })
        .catch(() => {});
    }
  }
  showToast(
    enabled
      ? '已开启划词自动弹卡片'
      : '已关闭划词自动弹卡片（按住 Option/Alt 划词可临时呼出）'
  );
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

chrome.storage?.onChanged?.addListener((changes, area) => {
  if (area !== 'local') return;
  if (changes[SETTINGS_KEY_HOVER]) {
    hoverCheckboxEl.checked = Boolean(changes[SETTINGS_KEY_HOVER].newValue);
  }
  if (changes[SETTINGS_KEY_SELECTION_POPUP]) {
    selectionCheckboxEl.checked = Boolean(
      changes[SETTINGS_KEY_SELECTION_POPUP].newValue
    );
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
    const stored = await chrome.storage.local.get([
      SETTINGS_KEY_HOVER,
      SETTINGS_KEY_SELECTION_POPUP,
    ]);
    hoverCheckboxEl.checked = Boolean(stored[SETTINGS_KEY_HOVER]);
    selectionCheckboxEl.checked = Boolean(stored[SETTINGS_KEY_SELECTION_POPUP]);
  } catch {
    hoverCheckboxEl.checked = false;
    selectionCheckboxEl.checked = false;
  }
  nanoBridge.connect();
  await Promise.all([refreshAll(), nanoBridge.refreshBanner()]);
}

void init();
