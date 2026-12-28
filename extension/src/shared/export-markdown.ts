import type { ThoughtTrail, TrailEdge, TrailNode } from './models';
import { formatDwellMs } from './url-utils';

function sanitizeMermaidId(rawId: string): string {
  const cleaned = rawId.replace(/[^A-Za-z0-9_]/g, '_');
  return /^[A-Za-z_]/.test(cleaned) ? cleaned : `n_${cleaned}`;
}

function escapeMermaidLabel(label: string, maxLen: number): string {
  const normalized = label
    .replaceAll('"', "'")
    .replaceAll('\r', ' ')
    .replaceAll('\n', ' ')
    .trim();
  return Array.from(normalized).slice(0, maxLen).join('');
}

function orderNodesTopologically(
  rootNodeId: string,
  nodes: TrailNode[],
  edges: TrailEdge[]
): TrailNode[] {
  const nodeById = new Map(nodes.map((node) => [node.id, node]));
  const outgoing = new Map<string, TrailEdge[]>();
  for (const edge of edges) {
    const list = outgoing.get(edge.fromNodeId) ?? [];
    list.push(edge);
    outgoing.set(edge.fromNodeId, list);
  }
  for (const list of outgoing.values()) {
    list.sort((a, b) => a.createdAt - b.createdAt);
  }

  const ordered: TrailNode[] = [];
  const visited = new Set<string>();

  const visit = (nodeId: string): void => {
    if (visited.has(nodeId)) return;
    const node = nodeById.get(nodeId);
    if (!node) return;
    visited.add(nodeId);
    ordered.push(node);
    for (const edge of outgoing.get(nodeId) ?? []) {
      visit(edge.toNodeId);
    }
  };

  visit(rootNodeId);

  const remaining = nodes
    .filter((node) => !visited.has(node.id))
    .sort((a, b) => a.createdAt - b.createdAt);
  ordered.push(...remaining);

  return ordered;
}

export function exportTrailToMarkdown(
  trail: ThoughtTrail,
  nodes: TrailNode[],
  edges: TrailEdge[]
): string {
  const orderedNodes = orderNodesTopologically(trail.rootNodeId, nodes, edges);
  const lines: string[] = [
    `# 思维链：${trail.title}`,
    '',
    `- 节点数：${nodes.length}`,
    `- 连线数：${edges.length}`,
    '',
    '## 探索节点与摘录',
    '',
  ];

  for (const node of orderedNodes) {
    const status = node.tabId !== undefined ? '打开中' : '已关闭';
    lines.push(`### ${node.title}`);
    lines.push(`- URL：${node.url}`);
    lines.push(`- 状态：${status} · 停留 ${formatDwellMs(node.dwellMs)}`);
    for (const lookup of node.lookups) {
      lines.push(`- 注脚 **${lookup.term}**：${lookup.explanation}`);
    }
    for (const takeaway of node.keyTakeaways) {
      lines.push(`- 收获：${takeaway}`);
    }
    lines.push('');
  }

  lines.push('## Mermaid 关系图', '', '```mermaid', 'flowchart TD');
  for (const node of orderedNodes) {
    const id = sanitizeMermaidId(node.id);
    const label = escapeMermaidLabel(node.title, 22);
    lines.push(`  ${id}["${label}"]`);
  }
  for (const edge of edges) {
    const fromId = sanitizeMermaidId(edge.fromNodeId);
    const toId = sanitizeMermaidId(edge.toNodeId);
    const rawLabel = edge.term || edge.searchQuery || edge.trigger;
    const label = escapeMermaidLabel(rawLabel, 14);
    lines.push(`  ${fromId} -- "${label}" --> ${toId}`);
  }
  lines.push('```');

  return lines.join('\n');
}
