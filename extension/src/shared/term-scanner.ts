export interface ScannedTermMatch {
  term: string;
  normalizedTerm: string;
  range: Range;
}

const SKIP_TAGS = new Set([
  'A',
  'BUTTON',
  'INPUT',
  'TEXTAREA',
  'SELECT',
  'OPTION',
  'PRE',
  'SCRIPT',
  'STYLE',
  'NOSCRIPT',
  'SVG',
  'NAV',
  'HEADER',
  'FOOTER',
  'ASIDE',
]);

const EN_STOP_WORDS = new Set([
  'the', 'this', 'that', 'these', 'those', 'there', 'their', 'about', 'above',
  'after', 'again', 'along', 'also', 'although', 'always', 'among', 'around',
  'because', 'before', 'behind', 'below', 'between', 'both', 'could', 'doing',
  'during', 'each', 'early', 'either', 'every', 'first', 'found', 'from',
  'further', 'getting', 'given', 'going', 'great', 'having', 'hence', 'here',
  'however', 'into', 'itself', 'just', 'known', 'large', 'later', 'least',
  'like', 'likely', 'local', 'made', 'make', 'making', 'many', 'more', 'most',
  'mostly', 'much', 'must', 'near', 'need', 'never', 'next', 'none', 'note',
  'often', 'once', 'only', 'open', 'other', 'others', 'over', 'part', 'people',
  'place', 'point', 'quite', 'rather', 'read', 'really', 'right', 'same',
  'second', 'seem', 'seems', 'seen', 'several', 'should', 'show', 'shown',
  'side', 'simple', 'simply', 'since', 'small', 'some', 'something', 'state',
  'still', 'such', 'sure', 'system', 'take', 'taken', 'than', 'that', 'them',
  'then', 'they', 'thing', 'things', 'think', 'third', 'those', 'though',
  'three', 'through', 'thus', 'time', 'today', 'together', 'under', 'until',
  'upon', 'used', 'using', 'very', 'want', 'well', 'were', 'what', 'when',
  'where', 'whether', 'which', 'while', 'whole', 'whose', 'will', 'with',
  'within', 'without', 'word', 'work', 'works', 'world', 'would', 'year',
  'years', 'your', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday',
  'saturday', 'sunday', 'january', 'february', 'march', 'april', 'june', 'july',
  'august', 'september', 'october', 'november', 'december', 'article', 'section',
  'chapter', 'figure', 'table', 'example', 'examples', 'overview', 'summary',
  'introduction', 'conclusion', 'references', 'contents', 'copyright', 'privacy',
  'terms', 'cookies', 'login', 'logout', 'signup', 'search', 'share', 'menu',
]);

const CJK_STOP_WORDS = new Set([
  '我们', '你们', '他们', '她们', '它们', '自己', '这个', '那个', '这些', '那些',
  '这样', '那样', '这里', '那里', '什么', '怎么', '为什么', '可以', '能够', '需要',
  '应该', '可能', '已经', '正在', '还是', '或者', '但是', '不过', '因为', '所以',
  '如果', '虽然', '然后', '并且', '而且', '同时', '因此', '于是', '对于', '关于',
  '通过', '根据', '按照', '进行', '实现', '使用', '提供', '支持', '包括', '以及',
  '问题', '方法', '方式', '情况', '时间', '地方', '内容', '文章', '部分', '一种',
  '一个', '两个', '没有', '不是', '不会', '不能', '不要', '非常', '比较', '更加',
  '目前', '现在', '以前', '之后', '以上', '以下', '其中', '其他', '另外', '例如',
  '比如', '就是', '只是', '都是', '也是', '还有', '所有', '一切', '很多', '一些',
  '开始', '结束', '继续', '直接', '间接', '相关', '对应', '主要', '重要', '基本',
]);

const CJK_ONLY_PATTERN = /^[\u4e00-\u9fff]+$/;
const ACRONYM_PATTERN = /^[A-Z][A-Z0-9]{1,7}$/;
const CAMEL_OR_DOTTED_PATTERN =
  /^(?:[a-z]+[A-Z][A-Za-z0-9]*|[A-Z][a-z]+[A-Z][A-Za-z0-9]*|[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)+|::[a-z-]+)$/;
const PROPER_NOUN_PATTERN = /^[A-Z][a-zA-Z0-9-]{2,22}$/;
const TECH_CJK_SUFFIX_PATTERN =
  /(算法|模型|协议|架构|引擎|管线|量化|机制|网络|缓存|接口|索引|渲染|编译|队列|调度|沙盒|事务|线程|进程|分层|向量|倒挂|交易|系统|理论|框架|策略|优化|函数|组件|路由|权限|加密|网关|标准|规范|原理)$/;

let zhSegmenter: Intl.Segmenter | null | undefined;

function getSegmenter(): Intl.Segmenter | null {
  if (zhSegmenter !== undefined) return zhSegmenter;
  try {
    if (typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function') {
      zhSegmenter = new Intl.Segmenter('zh-CN', { granularity: 'word' });
    } else {
      zhSegmenter = null;
    }
  } catch {
    zhSegmenter = null;
  }
  return zhSegmenter;
}

function isSentenceStart(text: string, index: number): boolean {
  const before = text.slice(0, index);
  if (before.trim().length === 0) return true;
  return /[.!?。！？:：\n]\s*$/.test(before);
}

function isCandidateTerm(
  raw: string,
  text: string,
  index: number,
  insideInlineCode: boolean
): boolean {
  const token = raw.trim();
  if (token.length < 2 || token.length > 36) return false;
  const lower = token.toLowerCase();

  if (insideInlineCode) {
    return /^[A-Za-z][A-Za-z0-9_.:-]{2,35}$/.test(token) && !EN_STOP_WORDS.has(lower);
  }

  if (CJK_ONLY_PATTERN.test(token)) {
    if (token.length < 3 || token.length > 8) return false;
    if (CJK_STOP_WORDS.has(token)) return false;
    return token.length >= 4 || TECH_CJK_SUFFIX_PATTERN.test(token);
  }

  if (EN_STOP_WORDS.has(lower)) return false;
  if (ACRONYM_PATTERN.test(token)) return true;
  if (CAMEL_OR_DOTTED_PATTERN.test(token)) return true;
  if (PROPER_NOUN_PATTERN.test(token)) {
    if (isSentenceStart(text, index) && !/[A-Z].*[A-Z]/.test(token)) {
      return false;
    }
    return true;
  }
  return false;
}

function findEnglishSpans(
  text: string,
  insideInlineCode: boolean
): Array<{ term: string; start: number; end: number }> {
  const results: Array<{ term: string; start: number; end: number }> = [];
  // Multi-word capitalized technical phrases (e.g. "CSS Custom Highlight API")
  const phraseRe =
    /\b(?:[A-Z][A-Za-z0-9-]{1,20})(?:\s+(?:[A-Z][A-Za-z0-9-]{1,20})){1,4}\b/g;
  const occupied: Array<[number, number]> = [];

  let m: RegExpExecArray | null;
  while ((m = phraseRe.exec(text)) !== null) {
    const rawPhrase = m[0];
    const tokenMatches = [...rawPhrase.matchAll(/[A-Za-z0-9-]+/g)];
    let left = 0;
    let right = tokenMatches.length;
    while (left < right && EN_STOP_WORDS.has(tokenMatches[left]![0].toLowerCase())) {
      left++;
    }
    while (right > left && EN_STOP_WORDS.has(tokenMatches[right - 1]![0].toLowerCase())) {
      right--;
    }
    if (right - left < 2) continue;
    const start = m.index + tokenMatches[left]!.index!;
    const lastTok = tokenMatches[right - 1]!;
    const end = m.index + lastTok.index! + lastTok[0].length;
    const phrase = text.slice(start, end).replace(/\s+/g, ' ');
    results.push({ term: phrase, start, end });
    occupied.push([start, end]);
  }

  const singleRe =
    /(?:::[a-z][a-z0-9-]*|\b[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)+\b|\b[A-Za-z][A-Za-z0-9-]{1,26}\b)/g;
  while ((m = singleRe.exec(text)) !== null) {
    const token = m[0];
    const start = m.index;
    const end = start + token.length;
    if (occupied.some(([os, oe]) => start >= os && end <= oe)) continue;
    if (isCandidateTerm(token, text, start, insideInlineCode)) {
      results.push({ term: token, start, end });
    }
  }

  results.sort((a, b) => a.start - b.start);
  return results;
}

function findCjkSpans(text: string): Array<{ term: string; start: number; end: number }> {
  if (!/[\u4e00-\u9fff]/.test(text)) return [];
  const segmenter = getSegmenter();
  if (!segmenter) return [];

  const results: Array<{ term: string; start: number; end: number }> = [];
  for (const seg of segmenter.segment(text)) {
    if (!seg.isWordLike) continue;
    // English tokens are already extracted by findEnglishSpans with phrase overlap checks.
    if (!CJK_ONLY_PATTERN.test(seg.segment)) continue;
    if (isCandidateTerm(seg.segment, text, seg.index, false)) {
      results.push({
        term: seg.segment,
        start: seg.index,
        end: seg.index + seg.segment.length,
      });
    }
  }
  return results;
}

export function extractSentenceContext(range: Range, maxChars = 200): string {
  const container =
    range.startContainer.nodeType === Node.ELEMENT_NODE
      ? (range.startContainer as Element)
      : range.startContainer.parentElement;
  const block =
    container?.closest('p, li, blockquote, dd, h1, h2, h3, h4, td, article, section') ??
    container;
  const fullText = (block?.textContent ?? range.toString()).replace(/\s+/g, ' ').trim();
  if (!fullText) return '';
  if (fullText.length <= maxChars) return fullText;

  const term = range.toString().trim();
  const idx = term ? fullText.indexOf(term) : 0;
  const center = idx >= 0 ? idx + Math.floor(term.length / 2) : 0;

  // Split into sentences preserving offsets to pick the term's sentence + neighbour.
  const sentenceRegex = /[^。！？.!?]+[。！？.!?]?/g;
  const spans: Array<{ start: number; end: number; text: string }> = [];
  let match: RegExpExecArray | null;
  while ((match = sentenceRegex.exec(fullText)) !== null) {
    spans.push({
      start: match.index,
      end: match.index + match[0].length,
      text: match[0].trim(),
    });
  }

  let targetIdx = spans.findIndex((s) => center >= s.start && center <= s.end);
  if (targetIdx < 0) targetIdx = 0;

  let snippet = spans[targetIdx]?.text ?? '';
  if (targetIdx + 1 < spans.length) {
    const nextText = spans[targetIdx + 1]?.text ?? '';
    if (nextText && snippet.length + nextText.length + 1 <= maxChars) {
      snippet = `${snippet} ${nextText}`.trim();
    }
  }

  if (snippet.length <= maxChars) {
    return snippet;
  }

  // Fallback window centered around the term.
  const half = Math.floor((maxChars - term.length) / 2);
  const start = Math.max(0, (idx >= 0 ? idx : 0) - Math.max(0, half));
  const end = Math.min(fullText.length, start + maxChars);
  let slice = fullText.slice(start, end).trim();
  if (start > 0) slice = `…${slice.slice(1)}`;
  if (end < fullText.length) slice = `${slice.slice(0, -1)}…`;
  return slice.slice(0, maxChars);
}

export function scanBlockForTerms(
  blockEl: Element,
  seenNormalized: Set<string>,
  options: {
    maxPerBlock?: number;
    maxTotal?: number;
    currentCount?: number;
    knownTerms?: Set<string>;
    blindSpotTerms?: Set<string>;
  } = {}
): ScannedTermMatch[] {
  const maxPerBlock = options.maxPerBlock ?? 3;
  const maxTotal = options.maxTotal ?? 24;
  const currentCount = options.currentCount ?? 0;
  const remaining = Math.min(maxPerBlock, maxTotal - currentCount);
  if (remaining <= 0) return [];

  const knownTerms = options.knownTerms;
  const blindSpotTerms = options.blindSpotTerms;

  const doc = blockEl.ownerDocument ?? document;
  const walker = doc.createTreeWalker(blockEl, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      const parent = node.parentElement;
      if (!parent) return NodeFilter.FILTER_REJECT;
      if (SKIP_TAGS.has(parent.tagName)) return NodeFilter.FILTER_REJECT;
      if (parent.closest('a, button, nav, header, footer, aside, pre, [contenteditable="true"], [aria-hidden="true"]')) {
        return NodeFilter.FILTER_REJECT;
      }
      if (parent.tagName === 'CODE' && (node.textContent?.trim().length ?? 0) > 36) {
        return NodeFilter.FILTER_REJECT;
      }
      const text = node.textContent ?? '';
      if (text.trim().length < 2) return NodeFilter.FILTER_SKIP;
      return NodeFilter.FILTER_ACCEPT;
    },
  });

  const collected: Array<ScannedTermMatch & { priority: number; order: number }> = [];
  const localSeen = new Set<string>();
  let order = 0;
  let textNode: Node | null = walker.nextNode();
  while (textNode) {
    const text = textNode.textContent ?? '';
    const insideInlineCode = textNode.parentElement?.tagName === 'CODE';
    const spans = [
      ...findEnglishSpans(text, Boolean(insideInlineCode)),
      ...findCjkSpans(text),
    ].sort((a, b) => a.start - b.start);

    for (const span of spans) {
      const normalized = span.term.toLowerCase();
      if (knownTerms?.has(normalized)) continue;
      if (seenNormalized.has(normalized) || localSeen.has(normalized)) continue;
      if (span.end > text.length) continue;

      const range = doc.createRange();
      range.setStart(textNode, span.start);
      range.setEnd(textNode, span.end);
      localSeen.add(normalized);
      collected.push({
        term: span.term,
        normalizedTerm: normalized,
        range,
        priority: blindSpotTerms?.has(normalized) ? 0 : 1,
        order: order++,
      });
    }
    textNode = walker.nextNode();
  }

  collected.sort((a, b) => a.priority - b.priority || a.order - b.order);
  const picked = collected.slice(0, remaining);
  for (const item of picked) {
    seenNormalized.add(item.normalizedTerm);
  }
  return picked.map(({ term, normalizedTerm, range }) => ({
    term,
    normalizedTerm,
    range,
  }));
}

export function hitTestTermRanges(
  x: number,
  y: number,
  entries: ScannedTermMatch[]
): ScannedTermMatch | null {
  const byRange = new Map<Range, ScannedTermMatch>();
  for (const entry of entries) {
    if (entry.range.startContainer.isConnected) {
      byRange.set(entry.range, entry);
    }
  }
  if (byRange.size === 0) return null;

  // Prefer Chrome 140+ native CSS.highlights.highlightsFromPoint(x, y).
  if (typeof CSS !== 'undefined' && typeof CSS.highlights?.highlightsFromPoint === 'function') {
    const hits = CSS.highlights.highlightsFromPoint(x, y);
    for (const hit of hits) {
      for (const range of hit.ranges) {
        const matched = byRange.get(range);
        if (matched) return matched;
      }
    }
  }

  // Fallback to Range.getClientRects() for older browsers or synthetic events.
  for (const entry of byRange.values()) {
    const rects =
      typeof entry.range.getClientRects === 'function'
        ? entry.range.getClientRects()
        : [];
    for (let i = 0; i < rects.length; i++) {
      const rect = rects[i];
      if (
        rect &&
        x >= rect.left - 2 &&
        x <= rect.right + 2 &&
        y >= rect.top - 2 &&
        y <= rect.bottom + 2
      ) {
        return entry;
      }
    }
  }

  return null;
}
