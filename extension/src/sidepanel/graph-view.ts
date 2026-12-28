import type { ThoughtTrail, TrailEdge, TrailNode } from '../shared/models';
import { buildDisplayGraph, computeDagLayout } from '../shared/trail-graph';

const SVG_NS = 'http://www.w3.org/2000/svg';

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

export function renderGraphView(params: {
  container: HTMLDivElement;
  trail: ThoughtTrail;
  nodes: TrailNode[];
  edges: TrailEdge[];
  foldSearch: boolean;
  hideBounce: boolean;
  activeTabId?: number;
  currentWindowId?: number;
  onHiddenSummary: (stats: {
    foldedSearchCount: number;
    bounceHiddenCount: number;
  }) => void;
}): void {
  const display = buildDisplayGraph(params.trail, params.nodes, params.edges, {
    foldSearch: params.foldSearch,
    hideBounce: params.hideBounce,
    activeTabId: params.activeTabId,
  });
  const layout = computeDagLayout(
    display.visibleNodes,
    display.displayEdges,
    params.trail.rootNodeId,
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
      posNode.node.tabId !== undefined &&
      posNode.node.tabId === params.activeTabId;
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
      chars.length > maxChars
        ? `${chars.slice(0, maxChars).join('')}…`
        : posNode.node.title;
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
        trailId: params.trail.id,
        nodeId: posNode.node.id,
        windowId: params.currentWindowId,
      });
    });
    svg.append(g);
  }

  params.container.textContent = '';
  params.container.append(svg);
  params.onHiddenSummary(display.hiddenStats);
}
