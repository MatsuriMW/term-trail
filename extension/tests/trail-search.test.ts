import { describe, expect, it } from 'vitest';
import type { ThoughtTrail, TrailNode } from '../src/shared/models';
import { searchTrails } from '../src/shared/trail-search';

describe('trail history full-text search', () => {
  const trails: ThoughtTrail[] = [
    {
      id: 't1',
      title: 'LLM 推理显存优化',
      rootNodeId: 'n1',
      color: 'blue',
      status: 'active',
      createdAt: 1,
      updatedAt: 100,
    },
    {
      id: 't2',
      title: '美债收益率倒挂分析',
      rootNodeId: 'n2',
      color: 'cyan',
      status: 'active',
      createdAt: 2,
      updatedAt: 200,
    },
  ];
  const nodes: TrailNode[] = [
    {
      id: 'n1',
      trailId: 't1',
      url: 'https://example.com/vllm',
      normalizedUrl: 'https://example.com/vllm',
      title: 'vLLM 官方博客',
      dwellMs: 12000,
      isSearchHub: false,
      pageSummary: 'PagedAttention reduces GPU memory fragmentation.',
      lookups: [
        {
          id: 'l1',
          term: 'KV Cache',
          contextSnippet: 'KV Cache fragmentation.',
          explanation: '键值缓存避免重复计算。',
          engine: 'wiki_mdn',
          timestamp: 10,
        },
      ],
      keyTakeaways: ['分块表引入极小寻址开销'],
      createdAt: 1,
      lastActiveAt: 1,
    },
    {
      id: 'n2',
      trailId: 't2',
      url: 'https://example.com/macro',
      normalizedUrl: 'https://example.com/macro',
      title: '基差交易解读',
      dwellMs: 15000,
      isSearchHub: false,
      lookups: [],
      keyTakeaways: ['注意国债期货交割期权'],
      createdAt: 2,
      lastActiveAt: 2,
    },
  ];

  it('matches multi-token queries across titles, summaries, lookups, and takeaways', () => {
    const hits = searchTrails('PagedAttention 寻址开销', trails, nodes);
    expect(hits.map((h) => h.trail.id)).toEqual(['t1']);

    const macroHits = searchTrails('交割期权', trails, nodes);
    expect(macroHits.map((h) => h.trail.id)).toEqual(['t2']);
    expect(macroHits[0]?.snippet).toContain('交割期权');

    expect(searchTrails('不存在关键词XYZ', trails, nodes)).toEqual([]);
  });
});
