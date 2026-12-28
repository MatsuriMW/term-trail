import { describe, expect, it } from 'vitest';
import type { ThoughtTrail, TrailEdge, TrailNode } from '../src/shared/models';
import { buildDisplayGraph, computeDagLayout } from '../src/shared/trail-graph';

function makeNode(overrides: Partial<TrailNode> & { id: string }): TrailNode {
  const { id, ...rest } = overrides;
  return {
    id,
    trailId: 't-1',
    url: `https://example.com/${id}`,
    normalizedUrl: `https://example.com/${id}`,
    title: `Node ${id}`,
    dwellMs: 12_000,
    isSearchHub: false,
    lookups: [],
    keyTakeaways: [],
    createdAt: 1000,
    lastActiveAt: 1000,
    ...rest,
  };
}

function makeEdge(
  id: string,
  fromNodeId: string,
  toNodeId: string,
  overrides: Partial<TrailEdge> = {}
): TrailEdge {
  return {
    id,
    trailId: 't-1',
    fromNodeId,
    toNodeId,
    trigger: 'term_search',
    createdAt: 1000,
    ...overrides,
  };
}

function boxesOverlap(
  a: { x: number; y: number; w: number; h: number },
  b: { x: number; y: number; w: number; h: number }
): boolean {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}

describe('trail-graph noise reduction & DAG layout', () => {
  const baseTrail: ThoughtTrail = {
    id: 't-1',
    title: 'Test Trail',
    rootNodeId: 'root',
    color: 'blue',
    status: 'active',
    createdAt: 1,
    updatedAt: 2,
  };

  it('folds search hub with visible descendant and hides <3s leaf bounces', () => {
    const nodes = [
      makeNode({ id: 'root', title: 'Root Article' }),
      makeNode({
        id: 'hub',
        title: 'Google Search',
        url: 'https://www.google.com/search?q=PagedAttention',
        isSearchHub: true,
      }),
      makeNode({ id: 'target', title: 'vLLM Paper' }),
      makeNode({ id: 'bounce', title: 'Quick Bounce', dwellMs: 1200 }),
      makeNode({ id: 'empty-hub', title: 'Empty Hub', isSearchHub: true }),
    ];
    const edges = [
      makeEdge('e1', 'root', 'hub', { searchQuery: 'PagedAttention' }),
      makeEdge('e2', 'hub', 'target', { trigger: 'hyperlink' }),
      makeEdge('e3', 'root', 'bounce', { trigger: 'hyperlink' }),
      makeEdge('e4', 'root', 'empty-hub', { searchQuery: 'KV Cache' }),
    ];

    const display = buildDisplayGraph(baseTrail, nodes, edges, {
      foldSearch: true,
      hideBounce: true,
    });

    expect(display.hiddenStats).toEqual({
      foldedSearchCount: 1,
      bounceHiddenCount: 1,
    });
    const visibleIds = display.visibleNodes.map((n) => n.id);
    expect(visibleIds).toContain('root');
    expect(visibleIds).toContain('target');
    expect(visibleIds).toContain('empty-hub');
    expect(visibleIds).not.toContain('hub');
    expect(visibleIds).not.toContain('bounce');

    const foldedEdge = display.displayEdges.find((e) => e.toNodeId === 'target');
    expect(foldedEdge?.foldedSearch).toBe(true);
    expect(foldedEdge?.fromNodeId).toBe('root');
    expect(foldedEdge?.label).toBe('PagedAttention');
  });

  it('keeps search hub visible when all outgoing targets are hidden bounces', () => {
    const nodes = [
      makeNode({ id: 'root' }),
      makeNode({ id: 'hub', isSearchHub: true }),
      makeNode({ id: 'bounce', dwellMs: 500 }),
    ];
    const edges = [
      makeEdge('e1', 'root', 'hub'),
      makeEdge('e2', 'hub', 'bounce'),
    ];
    const display = buildDisplayGraph(baseTrail, nodes, edges, {
      foldSearch: true,
      hideBounce: true,
    });
    expect(display.hiddenStats.foldedSearchCount).toBe(0);
    expect(display.hiddenStats.bounceHiddenCount).toBe(1);
    expect(display.visibleNodes.map((n) => n.id)).toEqual(['root', 'hub']);
  });

  it('computes strictly non-overlapping coordinates for a 25-node DAG with convergences', () => {
    const nodes: TrailNode[] = [makeNode({ id: 'n0', createdAt: 0 })];
    const edges: TrailEdge[] = [];
    for (let i = 1; i < 25; i++) {
      nodes.push(makeNode({ id: `n${i}`, title: `概念节点 ${i}`, createdAt: i }));
      const parent = `n${Math.floor((i - 1) / 3)}`;
      edges.push(makeEdge(`e-${i}`, parent, `n${i}`, { createdAt: i }));
      if (i % 5 === 0 && i >= 6) {
        edges.push(makeEdge(`conv-${i}`, `n${i - 2}`, `n${i}`, { trigger: 'hyperlink' }));
      }
    }

    const display = buildDisplayGraph(
      { ...baseTrail, rootNodeId: 'n0' },
      nodes,
      edges,
      { foldSearch: true, hideBounce: true }
    );
    const layout = computeDagLayout(
      display.visibleNodes,
      display.displayEdges,
      'n0'
    );
    expect(layout.nodes).toHaveLength(25);
    for (let i = 0; i < layout.nodes.length; i++) {
      for (let j = i + 1; j < layout.nodes.length; j++) {
        expect(boxesOverlap(layout.nodes[i]!, layout.nodes[j]!)).toBe(false);
      }
    }
    expect(layout.edges.some((e) => e.isConvergence)).toBe(true);
  });

  it('handles cycles safely in both folding and layout', () => {
    const nodes = [
      makeNode({ id: 'root' }),
      makeNode({ id: 'a', isSearchHub: true }),
      makeNode({ id: 'b', isSearchHub: true }),
      makeNode({ id: 'c' }),
    ];
    const edges = [
      makeEdge('e1', 'root', 'a'),
      makeEdge('e2', 'a', 'b'),
      makeEdge('e3', 'b', 'a'),
      makeEdge('e4', 'b', 'c'),
      makeEdge('e5', 'c', 'root'),
    ];
    const display = buildDisplayGraph(baseTrail, nodes, edges, {
      foldSearch: true,
      hideBounce: true,
    });
    const layout = computeDagLayout(
      display.visibleNodes,
      display.displayEdges,
      'root'
    );
    expect(layout.nodes.length).toBeGreaterThanOrEqual(2);
    expect(layout.edges.every((e) => e.path.startsWith('M'))).toBe(true);
  });
});
