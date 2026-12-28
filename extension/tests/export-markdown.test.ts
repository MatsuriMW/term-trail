import { describe, expect, it } from 'vitest';
import { exportTrailToMarkdown } from '../src/shared/export-markdown';
import type { ThoughtTrail, TrailEdge, TrailNode } from '../src/shared/models';

describe('exportTrailToMarkdown', () => {
  it('outputs structured Markdown with lookups, takeaways, and valid Mermaid flowchart TD', () => {
    const trail: ThoughtTrail = {
      id: 'trail-1',
      title: 'KV Cache 调研',
      rootNodeId: 'node-root',
      color: 'blue',
      status: 'active',
      createdAt: 1000,
      updatedAt: 2000,
    };
    const nodes: TrailNode[] = [
      {
        id: 'node-root',
        trailId: 'trail-1',
        url: 'https://example.com/root',
        normalizedUrl: 'https://example.com/root',
        title: '推理优化 "综述"',
        tabId: 1,
        dwellMs: 12_000,
        isSearchHub: false,
        lookups: [
          {
            id: 'lk-1',
            term: 'KV Cache',
            contextSnippet: 'KV Cache reduces recomputation.',
            explanation: 'Caches key/value tensors.',
            engine: 'wiki_mdn',
            timestamp: 1200,
          },
        ],
        keyTakeaways: ['分页管理可显著降低显存碎片。'],
        createdAt: 1000,
        lastActiveAt: 1500,
      },
      {
        id: 'node-2',
        trailId: 'trail-1',
        url: 'https://en.wikipedia.org/wiki/PagedAttention',
        normalizedUrl: 'https://en.wikipedia.org/wiki/PagedAttention',
        title: 'PagedAttention',
        dwellMs: 4000,
        isSearchHub: false,
        lookups: [],
        keyTakeaways: [],
        createdAt: 1600,
        lastActiveAt: 2000,
      },
    ];
    const edges: TrailEdge[] = [
      {
        id: 'edge-1',
        trailId: 'trail-1',
        fromNodeId: 'node-root',
        toNodeId: 'node-2',
        trigger: 'term_search',
        term: 'PagedAttention',
        createdAt: 1550,
      },
    ];

    const md = exportTrailToMarkdown(trail, nodes, edges);
    expect(md).toContain('# 思维链：KV Cache 调研');
    expect(md).toContain('- 节点数：2');
    expect(md).toContain('- 注脚 **KV Cache**：Caches key/value tensors.');
    expect(md).toContain('- 收获：分页管理可显著降低显存碎片。');
    expect(md).toContain('```mermaid\nflowchart TD');
    expect(md).toContain(`node_root["推理优化 '综述'"]`);
    expect(md).toContain('node_root -- "PagedAttention" --> node_2');
  });
});
