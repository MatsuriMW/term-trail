import type { TextQuoteSelector } from './models';

const CONTEXT_WINDOW_CHARS = 32;
const SKIP_TAG_NAMES = new Set([
  'SCRIPT',
  'STYLE',
  'NOSCRIPT',
  'TEXTAREA',
  'OPTION',
]);

interface IndexedTextSegment {
  node: Text;
  start: number;
  end: number;
}

interface TextIndex {
  fullText: string;
  segments: IndexedTextSegment[];
}

function isSkippedElement(el: Element | null): boolean {
  if (!el) return true;
  if (SKIP_TAG_NAMES.has(el.tagName)) return true;
  if (el.tagName.toLowerCase() === 'term-trail-card') return true;
  if (el.closest('script, style, noscript, textarea, term-trail-card')) {
    return true;
  }
  return false;
}

function buildTextIndex(root: Element): TextIndex {
  const doc = root.ownerDocument ?? document;
  const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      if (isSkippedElement(node.parentElement)) {
        return NodeFilter.FILTER_REJECT;
      }
      return NodeFilter.FILTER_ACCEPT;
    },
  });

  const segments: IndexedTextSegment[] = [];
  const parts: string[] = [];
  let cursor = 0;
  let current = walker.nextNode();
  while (current) {
    const textNode = current as Text;
    const text = textNode.data;
    if (text.length > 0) {
      segments.push({ node: textNode, start: cursor, end: cursor + text.length });
      parts.push(text);
      cursor += text.length;
    }
    current = walker.nextNode();
  }

  return { fullText: parts.join(''), segments };
}

function offsetFromBoundary(
  index: TextIndex,
  container: Node,
  offset: number
): number | null {
  if (container.nodeType === Node.TEXT_NODE) {
    const seg = index.segments.find((s) => s.node === container);
    if (!seg) return null;
    return Math.min(seg.end, seg.start + Math.max(0, offset));
  }

  // Element container: walk up to nearest child offset mapping.
  const children = container.childNodes;
  if (offset < children.length) {
    const child = children[offset]!;
    const seg = index.segments.find(
      (s) => child === s.node || child.contains(s.node)
    );
    if (seg) return seg.start;
  }
  if (offset > 0 && offset - 1 < children.length) {
    const prevChild = children[offset - 1]!;
    for (let i = index.segments.length - 1; i >= 0; i--) {
      const seg = index.segments[i]!;
      if (prevChild === seg.node || prevChild.contains(seg.node)) {
        return seg.end;
      }
    }
  }
  return null;
}

function createRangeFromOffsets(
  index: TextIndex,
  startOffset: number,
  endOffset: number,
  doc: Document
): Range | null {
  if (endOffset <= startOffset || index.segments.length === 0) return null;

  let startNode: Text | null = null;
  let startLocal = 0;
  let endNode: Text | null = null;
  let endLocal = 0;

  for (const seg of index.segments) {
    if (!startNode && startOffset >= seg.start && startOffset < seg.end) {
      startNode = seg.node;
      startLocal = startOffset - seg.start;
    }
    if (endOffset > seg.start && endOffset <= seg.end) {
      endNode = seg.node;
      endLocal = endOffset - seg.start;
      break;
    }
  }

  if (!startNode || !endNode) return null;
  const range = doc.createRange();
  range.setStart(startNode, startLocal);
  range.setEnd(endNode, endLocal);
  return range;
}

function suffixMatchScore(candidatePrefix: string, targetPrefix: string): number {
  if (!targetPrefix) return 0;
  const a = candidatePrefix.replace(/\s+/g, ' ');
  const b = targetPrefix.replace(/\s+/g, ' ');
  let matched = 0;
  const limit = Math.min(a.length, b.length);
  for (let i = 1; i <= limit; i++) {
    if (a[a.length - i] === b[b.length - i]) {
      matched += 1;
    } else {
      break;
    }
  }
  return matched / b.length;
}

function prefixMatchScore(candidateSuffix: string, targetSuffix: string): number {
  if (!targetSuffix) return 0;
  const a = candidateSuffix.replace(/\s+/g, ' ');
  const b = targetSuffix.replace(/\s+/g, ' ');
  let matched = 0;
  const limit = Math.min(a.length, b.length);
  for (let i = 0; i < limit; i++) {
    if (a[i] === b[i]) {
      matched += 1;
    } else {
      break;
    }
  }
  return matched / b.length;
}

function buildCollapsedTextMap(fullText: string): {
  text: string;
  rawIndices: number[];
} {
  const chars: string[] = [];
  const rawIndices: number[] = [];
  let prevSpace = false;

  for (let i = 0; i < fullText.length; i++) {
    const ch = fullText[i]!;
    const isSpace = /\s/.test(ch);
    if (isSpace) {
      if (!prevSpace) {
        chars.push(' ');
        rawIndices.push(i);
        prevSpace = true;
      }
      continue;
    }
    prevSpace = false;
    chars.push(ch);
    rawIndices.push(i);
  }

  return { text: chars.join(''), rawIndices };
}

/**
 * Captures a W3C TextQuoteSelector anchored inside `root` with 32-char prefix/suffix windows.
 */
export function captureTextQuoteSelector(
  range: Range,
  root: Element = document.body
): TextQuoteSelector | null {
  const exact = range.toString();
  if (!exact.trim()) return null;

  const index = buildTextIndex(root);
  const startOffset = offsetFromBoundary(
    index,
    range.startContainer,
    range.startOffset
  );
  const endOffset = offsetFromBoundary(index, range.endContainer, range.endOffset);
  if (startOffset === null || endOffset === null || endOffset <= startOffset) {
    return null;
  }

  return {
    type: 'TextQuoteSelector',
    exact: index.fullText.slice(startOffset, endOffset),
    prefix: index.fullText.slice(
      Math.max(0, startOffset - CONTEXT_WINDOW_CHARS),
      startOffset
    ),
    suffix: index.fullText.slice(
      endOffset,
      Math.min(index.fullText.length, endOffset + CONTEXT_WINDOW_CHARS)
    ),
  };
}

/**
 * Resolves a W3C TextQuoteSelector back to a live DOM Range, tolerating edits
 * elsewhere in the document and disambiguating duplicates via prefix/suffix similarity.
 */
export function resolveTextQuoteSelector(
  selector: TextQuoteSelector,
  root: Element = document.body
): Range | null {
  if (!selector.exact) return null;
  const doc = root.ownerDocument ?? document;
  const index = buildTextIndex(root);
  if (!index.fullText) return null;

  const candidates: Array<{ start: number; end: number }> = [];
  let searchFrom = 0;
  while (searchFrom <= index.fullText.length - selector.exact.length) {
    const found = index.fullText.indexOf(selector.exact, searchFrom);
    if (found < 0) break;
    candidates.push({ start: found, end: found + selector.exact.length });
    searchFrom = found + 1;
  }

  // Fallback: whitespace-collapsed match if line wraps/spaces shifted slightly.
  if (candidates.length === 0) {
    const collapsedExact = selector.exact.replace(/\s+/g, ' ').trim();
    if (collapsedExact) {
      const mapped = buildCollapsedTextMap(index.fullText);
      let from = 0;
      while (from <= mapped.text.length - collapsedExact.length) {
        const found = mapped.text.indexOf(collapsedExact, from);
        if (found < 0) break;
        const rawStart = mapped.rawIndices[found] ?? 0;
        const lastIdx = found + collapsedExact.length - 1;
        const rawEnd = (mapped.rawIndices[lastIdx] ?? rawStart) + 1;
        candidates.push({ start: rawStart, end: rawEnd });
        from = found + 1;
      }
    }
  }

  if (candidates.length === 0) return null;
  if (candidates.length === 1) {
    return createRangeFromOffsets(index, candidates[0]!.start, candidates[0]!.end, doc);
  }

  let best = candidates[0]!;
  let bestScore = -1;
  for (const cand of candidates) {
    const candPrefix = index.fullText.slice(
      Math.max(0, cand.start - Math.max(CONTEXT_WINDOW_CHARS, selector.prefix.length)),
      cand.start
    );
    const candSuffix = index.fullText.slice(
      cand.end,
      Math.min(
        index.fullText.length,
        cand.end + Math.max(CONTEXT_WINDOW_CHARS, selector.suffix.length)
      )
    );
    const score =
      suffixMatchScore(candPrefix, selector.prefix) +
      prefixMatchScore(candSuffix, selector.suffix);
    if (score > bestScore) {
      bestScore = score;
      best = cand;
    }
  }

  return createRangeFromOffsets(index, best.start, best.end, doc);
}
