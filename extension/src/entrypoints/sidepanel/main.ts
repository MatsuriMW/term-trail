import {
  BuiltInNanoSessionManager,
  checkNanoAvailability,
} from '../../ai/providers/builtin-nano';
import { getDb } from '../../shared/db';
import { exportTrailToMarkdown } from '../../shared/export-markdown';
import type {
  NanoBridgeRequest,
  NanoBridgeResponse,
  SwToPanelMessage,
  ThoughtTrail,
  TrailEdge,
  TrailNode,
  TriggerKind,
} from '../../shared/models';
import { formatDwellMs } from '../../shared/url-utils';

const SETTINGS_KEY_HOVER = 'termTrailHoverPreview';

const trailBarEl = document.getElementById('trail-bar') as HTMLDivElement;
const trailSelectEl = document.getElementById('trail-select') as HTMLSelectElement;
const nodeCountEl = document.getElementById('node-count') as HTMLSpanElement;
const renameBtnEl = document.getElementById('rename-btn') as HTMLButtonElement;
const renameFormEl = document.getElementById('rename-form') as HTMLFormElement;
const renameInputEl = document.getElementById('rename-input') as HTMLInputElement;
const renameCancelBtnEl = document.getElementById('rename-cancel-btn') as HTMLButtonElement;
const toggleHlBtnEl = document.getElementById('toggle-hl-btn') as HTMLButtonElement;
const optionsBtnEl = document.getElementById('options-btn') as HTMLButtonElement;
const nanoBannerEl = document.getElementById('nano-banner') as HTMLDivElement;
const nanoBannerTextEl = document.getElementById('nano-banner-text') as HTMLSpanElement;
const nanoDownloadBtnEl = document.getElementById('nano-download-btn') as HTMLButtonElement;
const emptyStateEl = document.getElementById('empty-state') as HTMLDivElement;
const outlineViewEl = document.getElementById('outline-view') as HTMLDivElement;
const exportBtnEl = document.getElementById('export-btn') as HTMLButtonElement;
const exportDrawerEl = document.getElementById('export-drawer') as HTMLElement;
const exportPreEl = document.getElementById('export-pre') as HTMLPreElement;
const exportCloseBtnEl = document.getElementById('export-close-btn') as HTMLButtonElement;
const exportCopyBtnEl = document.getElementById('export-copy-btn') as HTMLButtonElement;
const exportDownloadBtnEl = document.getElementById('export-download-btn') as HTMLButtonElement;
const hoverCheckboxEl = document.getElementById('hover-preview-checkbox') as HTMLInputElement;
const toastEl = document.getElementById('toast') as HTMLParagraphElement;

let trails: ThoughtTrail[] = [];
let selectedTrailId = '';
let activeTabId: number | undefined;
let currentMarkdown = '';
let currentNodes: TrailNode[] = [];
let currentEdges: TrailEdge[] = [];
let openTakeawayNodeId: string | null = null;
let toastTimer: number | null = null;

function showToast(text: string): void {
  toastEl.textContent = text;
  toastEl.hidden = false;
  if (toastTimer !== null) window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    toastEl.hidden = true;
  }, 2000);
}

function triggerVerb(trigger: TriggerKind): string {
  switch (trigger) {
    case 'term_search':
      return '搜词';
    case 'term_ref':
      return '参考';
    case 'hyperlink':
      return '链接';
    case 'same_tab_nav':
      return '跳转';
  }
}

function getSelectedTrail(): ThoughtTrail | undefined {
  return trails.find((t) => t.id === selectedTrailId) ?? trails[0];
}

function renderTrailSelector(): void {
  trailSelectEl.textContent = '';
  for (const trail of trails) {
    const opt = document.createElement('option');
    opt.value = trail.id;
    opt.textContent = trail.title;
    if (trail.id === selectedTrailId) opt.selected = true;
    trailSelectEl.append(opt);
  }
}

function renderOutline(
  trail: ThoughtTrail,
  nodes: TrailNode[],
  edges: TrailEdge[]
): void {
  const nodeById = new Map(nodes.map((n) => [n.id, n]));
  const outgoing = new Map<string, TrailEdge[]>();
  for (const edge of edges) {
    const list = outgoing.get(edge.fromNodeId) ?? [];
    list.push(edge);
    outgoing.set(edge.fromNodeId, list);
  }
  for (const list of outgoing.values()) {
    list.sort((a, b) => a.createdAt - b.createdAt);
  }

  const visited = new Set<string>();

  const buildBranch = (node: TrailNode, incomingEdge: TrailEdge | null): HTMLElement => {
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
      verb.textContent = `${triggerVerb(incomingEdge.trigger)}:`;
      const term = document.createElement('span');
      term.className = 'edge-term';
      term.textContent =
        incomingEdge.term || incomingEdge.searchQuery || node.title;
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
        const prefix = document.createTextNode('注脚 ');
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
      const childEdges = outgoing.get(node.id) ?? [];
      if (childEdges.length > 0) {
        const childrenWrap = document.createElement('div');
        childrenWrap.className = 'node-children';
        for (const edge of childEdges) {
          const child = nodeById.get(edge.toNodeId);
          if (child) {
            childrenWrap.append(buildBranch(child, edge));
          }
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
  for (const node of nodes) {
    if (!visited.has(node.id)) {
      outlineViewEl.append(buildBranch(node, null));
    }
  }
}

async function refreshAll(): Promise<void> {
  const db = getDb();
  const [tabs, allTrails] = await Promise.all([
    chrome.tabs.query({ active: true, currentWindow: true }),
    db.trails.orderBy('updatedAt').reverse().toArray(),
  ]);
  activeTabId = tabs[0]?.id;
  trails = allTrails;

  if (trails.length === 0) {
    selectedTrailId = '';
    currentNodes = [];
    currentEdges = [];
    trailBarEl.hidden = true;
    renameBtnEl.hidden = true;
    renameFormEl.hidden = true;
    emptyStateEl.hidden = false;
    outlineViewEl.hidden = true;
    exportBtnEl.disabled = true;
    return;
  }

  if (!trails.some((t) => t.id === selectedTrailId)) {
    selectedTrailId = trails[0]?.id ?? '';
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
  renameBtnEl.hidden = false;
  emptyStateEl.hidden = true;
  outlineViewEl.hidden = false;
  exportBtnEl.disabled = false;
  nodeCountEl.textContent = `${nodes.length} 节点`;

  renderTrailSelector();
  renderOutline(trail, nodes, edges);
}

trailSelectEl.addEventListener('change', () => {
  selectedTrailId = trailSelectEl.value;
  openTakeawayNodeId = null;
  void refreshAll();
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
  await chrome.runtime.sendMessage({ type: 'PANEL_TOGGLE_HIGHLIGHTS' });
  showToast('已切换当前页高亮');
});

optionsBtnEl.addEventListener('click', () => {
  void chrome.runtime.openOptionsPage();
});

const nanoManager = new BuiltInNanoSessionManager();
let nanoBridgePort: chrome.runtime.Port | null = null;

function connectNanoBridge(): void {
  try {
    const port = chrome.runtime.connect({ name: 'nano-window-bridge' });
    nanoBridgePort = port;
    port.onMessage.addListener((rawMsg: unknown) => {
      const req = rawMsg as NanoBridgeRequest | undefined;
      if (!req || req.type !== 'NANO_BRIDGE_PROMPT') return;

      const send = (payload: NanoBridgeResponse): void => {
        try {
          port.postMessage(payload);
        } catch {
          // Port closed; ignore.
        }
      };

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
    });
    port.onDisconnect.addListener(() => {
      if (nanoBridgePort === port) {
        nanoBridgePort = null;
      }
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
});

exportBtnEl.addEventListener('click', () => {
  const trail = getSelectedTrail();
  if (!trail) return;
  currentMarkdown = exportTrailToMarkdown(trail, currentNodes, currentEdges);
  exportPreEl.textContent = currentMarkdown;
  exportDrawerEl.hidden = false;
});

exportCloseBtnEl.addEventListener('click', () => {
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
  const safeName = trail.title
    .replace(/[\\/:*?"<>|\s]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'term-trail';
  const blob = new Blob([currentMarkdown], { type: 'text/markdown;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `${safeName}.md`;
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
  if (msg.type === 'TRAIL_UPDATED') {
    void refreshAll();
  } else if (msg.type === 'ACTIVE_TAB_CHANGED') {
    activeTabId = msg.tabId;
    void refreshAll();
  }
});

async function init(): Promise<void> {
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
