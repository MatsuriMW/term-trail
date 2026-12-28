import type { ThoughtTrail, TrailEdge, TrailNode, TriggerKind } from './models';
import { detectSearchHub } from './url-utils';

export const BOUNCE_DWELL_THRESHOLD_MS = 3000;

export interface DisplayEdge {
  id: string;
  fromNodeId: string;
  toNodeId: string;
  trigger: TriggerKind;
  verb: string;
  label: string;
  contextSnippet?: string;
  foldedSearch: boolean;
}

export interface HiddenStats {
  foldedSearchCount: number;
  bounceHiddenCount: number;
}

export interface DisplayGraph {
  visibleNodes: TrailNode[];
  displayEdges: DisplayEdge[];
  childrenByNode: Map<string, Array<{ edge: DisplayEdge; node: TrailNode }>>;
  hiddenStats: HiddenStats;
}

export interface PositionedDagNode {
  node: TrailNode;
  layer: number;
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface PositionedDagEdge {
  edge: DisplayEdge;
  path: string;
  isConvergence: boolean;
  labelX: number;
  labelY: number;
}

export interface DagLayout {
  width: number;
  height: number;
  nodes: PositionedDagNode[];
  edges: PositionedDagEdge[];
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

export function buildDisplayGraph(
  trail: ThoughtTrail,
  nodes: TrailNode[],
  edges: TrailEdge[],
  options: {
    foldSearch: boolean;
    hideBounce: boolean;
    activeTabId?: number;
  }
): DisplayGraph {
  const nodeById = new Map(nodes.map((n) => [n.id, n]));
  const rawOutByNode = new Map<string, TrailEdge[]>();
  for (const edge of edges) {
    if (!nodeById.has(edge.fromNodeId) || !nodeById.has(edge.toNodeId)) continue;
    const list = rawOutByNode.get(edge.fromNodeId) ?? [];
    list.push(edge);
    rawOutByNode.set(edge.fromNodeId, list);
  }
  for (const list of rawOutByNode.values()) {
    list.sort((a, b) => a.createdAt - b.createdAt);
  }

  const bounceHiddenIds = new Set<string>();
  if (options.hideBounce) {
    for (const node of nodes) {
      if (node.id === trail.rootNodeId) continue;
      const isLiveActive =
        options.activeTabId !== undefined && node.tabId === options.activeTabId;
      const outEdges = rawOutByNode.get(node.id) ?? [];
      if (
        !isLiveActive &&
        node.dwellMs < BOUNCE_DWELL_THRESHOLD_MS &&
        outEdges.length === 0
      ) {
        bounceHiddenIds.add(node.id);
      }
    }
  }

  const foldedSearchIds = new Set<string>();
  if (options.foldSearch) {
    // Only fold a search hub if at least one non-bounce descendant is reachable from it.
    const hasVisibleDescendant = (startId: string): boolean => {
      const seen = new Set<string>([startId]);
      const stack = (rawOutByNode.get(startId) ?? []).map((e) => e.toNodeId);
      while (stack.length > 0) {
        const nextId = stack.pop()!;
        if (seen.has(nextId)) continue;
        seen.add(nextId);
        if (bounceHiddenIds.has(nextId)) continue;
        const target = nodeById.get(nextId);
        if (!target) continue;
        if (!target.isSearchHub) return true;
        for (const e of rawOutByNode.get(nextId) ?? []) {
          stack.push(e.toNodeId);
        }
      }
      return false;
    };

    for (const node of nodes) {
      if (node.id === trail.rootNodeId) continue;
      if (bounceHiddenIds.has(node.id)) continue;
      if (!node.isSearchHub) continue;
      const outEdges = rawOutByNode.get(node.id) ?? [];
      if (outEdges.length > 0 && hasVisibleDescendant(node.id)) {
        foldedSearchIds.add(node.id);
      }
    }
  }

  const visibleNodes = nodes.filter(
    (node) => !bounceHiddenIds.has(node.id) && !foldedSearchIds.has(node.id)
  );
  const visibleNodeIds = new Set(visibleNodes.map((n) => n.id));

  const displayEdges: DisplayEdge[] = [];
  const edgeDedup = new Set<string>();

  const emitDisplayEdge = (edge: DisplayEdge): void => {
    if (edge.fromNodeId === edge.toNodeId) return;
    if (!visibleNodeIds.has(edge.fromNodeId) || !visibleNodeIds.has(edge.toNodeId)) {
      return;
    }
    const key = `${edge.fromNodeId}=>${edge.toNodeId}::${edge.label}`;
    if (edgeDedup.has(key)) return;
    edgeDedup.add(key);
    displayEdges.push(edge);
  };

  for (const sourceNode of visibleNodes) {
    const initialEdges = rawOutByNode.get(sourceNode.id) ?? [];
    for (const edge of initialEdges) {
      if (bounceHiddenIds.has(edge.toNodeId)) continue;

      if (!foldedSearchIds.has(edge.toNodeId)) {
        const target = nodeById.get(edge.toNodeId);
        if (!target) continue;
        emitDisplayEdge({
          id: edge.id,
          fromNodeId: sourceNode.id,
          toNodeId: target.id,
          trigger: edge.trigger,
          verb: triggerVerb(edge.trigger),
          label: edge.term || edge.searchQuery || target.title,
          contextSnippet: edge.contextSnippet,
          foldedSearch: false,
        });
        continue;
      }

      // Traverse through one or more folded search hubs with cycle protection.
      const stack: Array<{
        hubId: string;
        entryEdge: TrailEdge;
        visited: Set<string>;
      }> = [
        {
          hubId: edge.toNodeId,
          entryEdge: edge,
          visited: new Set([sourceNode.id, edge.toNodeId]),
        },
      ];

      while (stack.length > 0) {
        const item = stack.pop()!;
        const hubNode = nodeById.get(item.hubId);
        if (!hubNode) continue;
        const hubQuery =
          item.entryEdge.searchQuery ||
          item.entryEdge.term ||
          detectSearchHub(hubNode.url).query ||
          hubNode.title;

        for (const out of rawOutByNode.get(item.hubId) ?? []) {
          if (item.visited.has(out.toNodeId) || bounceHiddenIds.has(out.toNodeId)) {
            continue;
          }
          if (foldedSearchIds.has(out.toNodeId)) {
            const nextVisited = new Set(item.visited);
            nextVisited.add(out.toNodeId);
            stack.push({
              hubId: out.toNodeId,
              entryEdge: item.entryEdge,
              visited: nextVisited,
            });
            continue;
          }
          emitDisplayEdge({
            id: `${item.entryEdge.id}__${out.id}`,
            fromNodeId: sourceNode.id,
            toNodeId: out.toNodeId,
            trigger: 'term_search',
            verb: '搜',
            label: hubQuery,
            contextSnippet: item.entryEdge.contextSnippet || out.contextSnippet,
            foldedSearch: true,
          });
        }
      }
    }
  }

  const childrenByNode = new Map<
    string,
    Array<{ edge: DisplayEdge; node: TrailNode }>
  >();
  for (const edge of displayEdges) {
    const target = nodeById.get(edge.toNodeId);
    if (!target) continue;
    const list = childrenByNode.get(edge.fromNodeId) ?? [];
    list.push({ edge, node: target });
    childrenByNode.set(edge.fromNodeId, list);
  }

  return {
    visibleNodes,
    displayEdges,
    childrenByNode,
    hiddenStats: {
      foldedSearchCount: foldedSearchIds.size,
      bounceHiddenCount: bounceHiddenIds.size,
    },
  };
}

export function computeDagLayout(
  visibleNodes: TrailNode[],
  displayEdges: DisplayEdge[],
  rootNodeId: string,
  options: { minWidth?: number } = {}
): DagLayout {
  const minWidth = options.minWidth ?? 328;
  const nodeH = 44;
  const rowGap = 78;
  const colGap = 14;
  const padX = 14;
  const padTop = 18;
  const padBottom = 18;

  if (visibleNodes.length === 0) {
    return { width: minWidth, height: 140, nodes: [], edges: [] };
  }

  const nodeIds = new Set(visibleNodes.map((n) => n.id));
  const outById = new Map<string, string[]>();
  const inById = new Map<string, string[]>();
  for (const id of nodeIds) {
    outById.set(id, []);
    inById.set(id, []);
  }
  for (const edge of displayEdges) {
    if (!nodeIds.has(edge.fromNodeId) || !nodeIds.has(edge.toNodeId)) continue;
    if (edge.fromNodeId === edge.toNodeId) continue;
    outById.get(edge.fromNodeId)!.push(edge.toNodeId);
    inById.get(edge.toNodeId)!.push(edge.fromNodeId);
  }

  // Layer assignment via cycle-safe BFS + bounded longest-path relaxation.
  const layers = new Map<string, number>();
  const startId = nodeIds.has(rootNodeId) ? rootNodeId : visibleNodes[0]!.id;
  layers.set(startId, 0);
  const queue: string[] = [startId];
  const maxLayer = visibleNodes.length;

  while (queue.length > 0) {
    const current = queue.shift()!;
    const currentLayer = layers.get(current) ?? 0;
    for (const next of outById.get(current) ?? []) {
      if (!layers.has(next)) {
        layers.set(next, Math.min(maxLayer, currentLayer + 1));
        queue.push(next);
      }
    }
  }

  for (const node of visibleNodes) {
    if (!layers.has(node.id)) {
      layers.set(node.id, 0);
    }
  }

  // Relax forward edges a bounded number of passes so convergence nodes sink below parents.
  for (let pass = 0; pass < Math.min(6, visibleNodes.length); pass++) {
    let changed = false;
    for (const edge of displayEdges) {
      const fromL = layers.get(edge.fromNodeId);
      const toL = layers.get(edge.toNodeId);
      if (fromL === undefined || toL === undefined) continue;
      if (fromL >= toL && toL <= fromL && fromL + 1 < maxLayer) {
        // Avoid pushing cycles endlessly by only relaxing when edge target isn't root.
        if (edge.toNodeId !== startId) {
          const parents = inById.get(edge.toNodeId) ?? [];
          if (!parents.includes(edge.toNodeId) && fromL < maxLayer - 1) {
            // Skip relaxation if toNodeId can reach fromNodeId (true cycle).
            const reachesBack = (() => {
              const seen = new Set<string>([edge.toNodeId]);
              const stack = [...(outById.get(edge.toNodeId) ?? [])];
              while (stack.length > 0) {
                const cur = stack.pop()!;
                if (cur === edge.fromNodeId) return true;
                if (seen.has(cur)) continue;
                seen.add(cur);
                for (const nxt of outById.get(cur) ?? []) stack.push(nxt);
              }
              return false;
            })();
            if (!reachesBack) {
              layers.set(edge.toNodeId, fromL + 1);
              changed = true;
            }
          }
        }
      }
    }
    if (!changed) break;
  }

  // Compress any empty layers.
  const uniqueLayers = [...new Set(layers.values())].sort((a, b) => a - b);
  const layerRemap = new Map(uniqueLayers.map((l, idx) => [l, idx]));
  const rows: TrailNode[][] = Array.from({ length: uniqueLayers.length }, () => []);
  for (const node of visibleNodes) {
    const mapped = layerRemap.get(layers.get(node.id) ?? 0) ?? 0;
    rows[mapped]!.push(node);
  }

  const rowIndexOrder = new Map<string, number>();
  for (let r = 0; r < rows.length; r++) {
    const row = rows[r]!;
    row.sort((a, b) => {
      if (r > 0) {
        const avg = (nodeId: string): number => {
          const parents = (inById.get(nodeId) ?? []).filter((pid) =>
            rowIndexOrder.has(pid)
          );
          if (parents.length === 0) return Number.POSITIVE_INFINITY;
          return (
            parents.reduce((sum, pid) => sum + (rowIndexOrder.get(pid) ?? 0), 0) /
            parents.length
          );
        };
        const diff = avg(a.id) - avg(b.id);
        if (Number.isFinite(diff) && diff !== 0) return diff;
      }
      return a.createdAt - b.createdAt;
    });
    row.forEach((node, idx) => {
      rowIndexOrder.set(node.id, idx);
    });
  }

  const rowNodeWidth = (count: number): number =>
    count === 1 ? 240 : count === 2 ? 144 : 124;

  const width = Math.max(
    minWidth,
    ...rows.map((row) => {
      const nw = rowNodeWidth(row.length);
      return padX * 2 + row.length * nw + Math.max(0, row.length - 1) * colGap;
    })
  );

  const posById = new Map<string, PositionedDagNode>();
  const positionedNodes: PositionedDagNode[] = [];

  rows.forEach((row, layerIdx) => {
    const nw = rowNodeWidth(row.length);
    const totalW = row.length * nw + Math.max(0, row.length - 1) * colGap;
    const startX = Math.round((width - totalW) / 2);
    const y = padTop + layerIdx * rowGap;

    row.forEach((node, colIdx) => {
      const positioned: PositionedDagNode = {
        node,
        layer: layerIdx,
        x: startX + colIdx * (nw + colGap),
        y,
        w: nw,
        h: nodeH,
      };
      posById.set(node.id, positioned);
      positionedNodes.push(positioned);
    });
  });

  const height =
    padTop + padBottom + Math.max(1, rows.length) * rowGap - (rowGap - nodeH);

  const positionedEdges: PositionedDagEdge[] = [];
  for (const edge of displayEdges) {
    const a = posById.get(edge.fromNodeId);
    const b = posById.get(edge.toNodeId);
    if (!a || !b) continue;
    const isConvergence = (inById.get(edge.toNodeId)?.length ?? 0) > 1;

    let path: string;
    let labelX: number;
    let labelY: number;

    if (a.layer < b.layer) {
      const x1 = a.x + a.w / 2;
      const y1 = a.y + a.h;
      const x2 = b.x + b.w / 2;
      const y2 = b.y;
      const midY = Math.round((y1 + y2) / 2);
      path = `M${x1},${y1} C${x1},${midY} ${x2},${midY} ${x2},${y2}`;
      labelX = Math.round((x1 + x2) / 2);
      labelY = midY;
    } else if (a.layer === b.layer) {
      const x1 = a.x + a.w / 2;
      const y1 = a.y;
      const x2 = b.x + b.w / 2;
      const y2 = b.y;
      const arcY = Math.max(4, y1 - 24);
      path = `M${x1},${y1} C${x1},${arcY} ${x2},${arcY} ${x2},${y2}`;
      labelX = Math.round((x1 + x2) / 2);
      labelY = arcY;
    } else {
      // Back edge routed around the right side so it never crosses boxes horizontally.
      const x1 = a.x + a.w;
      const y1 = a.y + a.h / 2;
      const x2 = b.x + b.w;
      const y2 = b.y + b.h / 2;
      const curveX = Math.min(width - 4, Math.max(x1, x2) + 28);
      path = `M${x1},${y1} C${curveX},${y1} ${curveX},${y2} ${x2},${y2}`;
      labelX = curveX - 6;
      labelY = Math.round((y1 + y2) / 2);
    }

    positionedEdges.push({ edge, path, isConvergence, labelX, labelY });
  }

  return {
    width,
    height,
    nodes: positionedNodes,
    edges: positionedEdges,
  };
}
