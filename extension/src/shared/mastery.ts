import type { TermTrailDb } from './db';
import type {
  MasterySnapshot,
  TermCacheEntry,
  TermMasteryEntry,
  TrailNode,
} from './models';

export const BLIND_SPOT_THRESHOLD = 2;

export async function readMasterySnapshot(
  db: TermTrailDb
): Promise<MasterySnapshot> {
  const all = await db.termMastery.orderBy('lookupCount').reverse().toArray();
  const knownTerms: string[] = [];
  const blindSpots: TermMasteryEntry[] = [];
  const countsByNormalized: Record<string, number> = {};

  for (const entry of all) {
    const key = entry.normalizedTerm.trim().toLowerCase();
    if (!key) continue;
    countsByNormalized[key] = entry.lookupCount;
    if (entry.status === 'known') {
      knownTerms.push(key);
    } else if (entry.lookupCount >= BLIND_SPOT_THRESHOLD) {
      blindSpots.push(entry);
    }
  }

  return { knownTerms, blindSpots, countsByNormalized };
}

export async function setTermMasteryStatus(
  db: TermTrailDb,
  term: string,
  status: 'known' | 'learning',
  nowMs = Date.now()
): Promise<TermMasteryEntry> {
  const trimmed = term.trim();
  const normalizedTerm = trimmed.toLowerCase();
  if (!normalizedTerm) {
    throw new Error('Term cannot be empty');
  }
  const existing = await db.termMastery.get(normalizedTerm);
  const next: TermMasteryEntry = existing
    ? {
        ...existing,
        term: existing.term || trimmed,
        status,
        lastLookedUpAt: nowMs,
      }
    : {
        term: trimmed,
        normalizedTerm,
        lookupCount: 1,
        status,
        lastLookedUpAt: nowMs,
      };
  await db.termMastery.put(next);
  return next;
}

export function exportBlindSpotsToFlashcardsMarkdown(
  entries: TermMasteryEntry[],
  nodes: TrailNode[],
  cacheEntries: TermCacheEntry[]
): string {
  const targets = entries
    .filter((e) => e.status === 'learning' && e.lookupCount >= BLIND_SPOT_THRESHOLD)
    .sort((a, b) => b.lookupCount - a.lookupCount || b.lastLookedUpAt - a.lastLookedUpAt);

  const noteByTerm = new Map<string, { explanation: string; url?: string; context?: string }>();
  for (const node of nodes) {
    for (const lk of node.lookups) {
      const key = lk.term.trim().toLowerCase();
      if (!noteByTerm.has(key) && lk.explanation) {
        noteByTerm.set(key, {
          explanation: lk.explanation,
          url: node.url,
          context: lk.contextSnippet,
        });
      }
    }
  }
  for (const cached of cacheEntries) {
    const key = cached.term.trim().toLowerCase();
    if (!noteByTerm.has(key) && cached.explanation) {
      noteByTerm.set(key, {
        explanation: cached.explanation,
        url: cached.sources?.[0]?.url,
      });
    }
  }

  const lines: string[] = [
    '# 认知盲区复习卡草稿',
    '',
    `- 收录词数：${targets.length}（跨会话查询 ≥ ${BLIND_SPOT_THRESHOLD} 次且未标为已懂）`,
    '',
  ];

  if (targets.length === 0) {
    lines.push('暂无符合条件的高频盲区词。');
    return lines.join('\n');
  }

  for (const entry of targets) {
    const key = entry.normalizedTerm.trim().toLowerCase();
    const detail = noteByTerm.get(key);
    lines.push(`## [[${entry.term}]]（已查 ${entry.lookupCount} 次）`);
    if (detail?.context) {
      lines.push(`- 常见语境：${detail.context}`);
    }
    lines.push(`- 问：**${entry.term}** 的核心定义与作用是什么？`);
    lines.push(
      `- 答：${detail?.explanation ?? '（待补充：可在网页点开该术语生成释义）'}`
    );
    if (detail?.url) {
      lines.push(`- 出处：${detail.url}`);
    }
    lines.push('');
  }

  return lines.join('\n').trimEnd();
}
