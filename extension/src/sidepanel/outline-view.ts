import type { ThoughtTrail, TrailEdge, TrailNode } from '../shared/models';
import { buildDisplayGraph, type DisplayEdge } from '../shared/trail-graph';
import { formatDwellMs } from '../shared/url-utils';

export function renderOutlineView(params: {
  container: HTMLDivElement;
  trail: ThoughtTrail;
  nodes: TrailNode[];
  edges: TrailEdge[];
  foldSearch: boolean;
  hideBounce: boolean;
  activeTabId?: number;
  currentWindowId?: number;
  openTakeawayNodeId: string | null;
  onSetOpenTakeawayNodeId: (nodeId: string | null) => void;
  onHiddenSummary: (stats: {
    foldedSearchCount: number;
    bounceHiddenCount: number;
  }) => void;
  showToast: (text: string) => void;
}): void {
  const display = buildDisplayGraph(params.trail, params.nodes, params.edges, {
    foldSearch: params.foldSearch,
    hideBounce: params.hideBounce,
    activeTabId: params.activeTabId,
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

    const isCurrent =
      node.tabId !== undefined && node.tabId === params.activeTabId;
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
        trailId: params.trail.id,
        nodeId: node.id,
        windowId: params.currentWindowId,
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
        const prefix = document.createTextNode(
          lk.selector ? '回标注脚 ' : '注脚 '
        );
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
      if (params.openTakeawayNodeId === node.id) {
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
          params.onSetOpenTakeawayNodeId(null);
          await chrome.runtime.sendMessage({
            type: 'PANEL_ADD_TAKEAWAY',
            trailId: params.trail.id,
            nodeId: node.id,
            text,
          });
          params.showToast('已记入收获');
        });
        card.append(form);
        queueMicrotask(() => input.focus());
      } else {
        const trigger = document.createElement('button');
        trigger.type = 'button';
        trigger.className = 'takeaway-trigger';
        trigger.textContent = '+ 摘录收获';
        trigger.addEventListener('click', () => {
          params.onSetOpenTakeawayNodeId(node.id);
          renderOutlineView({ ...params, openTakeawayNodeId: node.id });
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

  params.container.textContent = '';
  const root = nodeById.get(params.trail.rootNodeId);
  if (root) {
    params.container.append(buildBranch(root, null));
  }
  for (const node of display.visibleNodes) {
    if (!visited.has(node.id)) {
      params.container.append(buildBranch(node, null));
    }
  }

  params.onHiddenSummary(display.hiddenStats);
}
