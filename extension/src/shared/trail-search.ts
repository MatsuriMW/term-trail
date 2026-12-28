import type { ThoughtTrail, TrailNode } from './models';

export interface TrailSearchMatch {
  trail: ThoughtTrail;
  score: number;
  snippet: string;
}

export function searchTrails(
  rawQuery: string,
  trails: ThoughtTrail[],
  allNodes: TrailNode[]
): TrailSearchMatch[] {
  const tokens = rawQuery
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
  if (tokens.length === 0) {
    return trails.map((trail) => ({ trail, score: 0, snippet: '' }));
  }

  const nodesByTrail = new Map<string, TrailNode[]>();
  for (const node of allNodes) {
    const list = nodesByTrail.get(node.trailId) ?? [];
    list.push(node);
    nodesByTrail.set(node.trailId, list);
  }

  const matches: TrailSearchMatch[] = [];
  for (const trail of trails) {
    const nodes = nodesByTrail.get(trail.id) ?? [];
    const fields: Array<{ text: string; weight: number }> = [
      { text: trail.title, weight: 8 },
    ];
    for (const node of nodes) {
      fields.push({ text: node.title, weight: 5 });
      fields.push({ text: node.url, weight: 2 });
      if (node.pageSummary) fields.push({ text: node.pageSummary, weight: 2 });
      for (const lk of node.lookups) {
        fields.push({ text: `${lk.term}：${lk.explanation}`, weight: 4 });
      }
      for (const tk of node.keyTakeaways) {
        fields.push({ text: tk, weight: 4 });
      }
    }

    const combinedLower = fields.map((f) => f.text.toLowerCase()).join('\n');
    if (!tokens.every((tok) => combinedLower.includes(tok))) {
      continue;
    }

    let score = 0;
    let bestSnippet = '';
    let bestSnippetScore = -1;
    for (const field of fields) {
      const lower = field.text.toLowerCase();
      let fieldHits = 0;
      for (const tok of tokens) {
        if (lower.includes(tok)) fieldHits += field.weight;
      }
      score += fieldHits;
      if (fieldHits > bestSnippetScore && field.text.trim()) {
        bestSnippetScore = fieldHits;
        bestSnippet = field.text.replace(/\s+/g, ' ').trim();
      }
    }

    const snippet =
      bestSnippet.length > 72 ? `${bestSnippet.slice(0, 72)}…` : bestSnippet;
    matches.push({ trail, score, snippet });
  }

  matches.sort(
    (a, b) => b.score - a.score || b.trail.updatedAt - a.trail.updatedAt
  );
  return matches;
}
