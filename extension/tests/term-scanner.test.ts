import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { passesDensityGate } from '../src/adapters/generic';
import { resolveTermFromWikiMdn } from '../src/ai/providers/wiki-mdn';
import { TermTrailDb } from '../src/shared/db';
import {
  extractSentenceContext,
  scanBlockForTerms,
} from '../src/shared/term-scanner';

describe('Defuddle density gate (zero host DOM mutation)', () => {
  it('accepts prose articles without mutating host DOM nodes', () => {
    document.body.innerHTML = `
      <article>
        <h1>Modern Browser Extension Pipelines</h1>
        <p>Early browser extensions injected thousands of span elements into article paragraphs, which often disrupted React hydration and layout stability across complex documentation sites. Modern standards introduced CSS Custom Highlight API so extensions can paint text decorations directly during rendering without modifying any DOM nodes inside the host tree.</p>
        <p>With highlightsFromPoint available in Chrome 140 and newer versions, hit testing runs natively in the browser compositor and supports both regular documents and Shadow DOM trees efficiently. Combined with local word segmentation and IndexedDB storage, tools remain responsive even on lengthy technical specifications and academic papers.</p>
        <p>Privacy-first architectures keep term lookup context concise by extracting only the surrounding sentence instead of uploading full page content to remote cloud services. When a user decides to research further, deterministic tab grouping preserves context across every subsequent jump.</p>
      </article>
    `;
    const firstParagraph = document.querySelector('p');
    const htmlBefore = document.body.innerHTML;

    expect(passesDensityGate(document)).toBe(true);
    expect(document.body.innerHTML).toBe(htmlBefore);
    expect(document.querySelector('p')).toBe(firstParagraph);
  });

  it('stays quiet on short form-heavy admin dashboards', () => {
    document.body.innerHTML = `
      <main>
        <form>
          ${Array.from({ length: 10 }, (_, i) => `<input name="field${i}" /><button>Save ${i}</button>`).join('')}
        </form>
      </main>
    `;
    expect(passesDensityGate(document)).toBe(false);
  });
});

describe('term-scanner', () => {
  it('extracts English acronyms/APIs and CJK technical terms while skipping links and deduplicating', () => {
    document.body.innerHTML = `
      <p id="p1">我们使用 PagedAttention 优化 KV Cache 显存碎片，配合 <code>highlightsFromPoint</code> 和 <a>ignoredLink</a> 提升吞吐。</p>
      <p id="p2">第二段再次提到 KV Cache 与 量化算法 以及 Speculative Decoding 策略。</p>
    `;
    const seen = new Set<string>();
    const m1 = scanBlockForTerms(document.getElementById('p1')!, seen, {
      maxPerBlock: 3,
      maxTotal: 24,
      currentCount: 0,
    });
    const m2 = scanBlockForTerms(document.getElementById('p2')!, seen, {
      maxPerBlock: 3,
      maxTotal: 24,
      currentCount: m1.length,
    });

    const terms = [...m1, ...m2].map((m) => m.term);
    expect(terms).toContain('PagedAttention');
    expect(terms).toContain('KV Cache');
    expect(terms).not.toContain('KV');
    expect(terms).not.toContain('Cache');
    expect(terms).not.toContain('ignoredLink');
    expect(terms.filter((t) => t === 'KV Cache')).toHaveLength(1);
    expect(m1.length).toBeLessThanOrEqual(3);
  });

  it('strips leading/trailing English stop words from capitalized phrases and avoids CJK segmenter English duplicates', () => {
    document.body.innerHTML = `
      <p id="mixed">The CSS Custom Highlight API 用于无侵入高亮，支持 Speculative Decoding 加速。</p>
    `;
    const found = scanBlockForTerms(document.getElementById('mixed')!, new Set(), {
      maxPerBlock: 6,
    });
    const terms = found.map((m) => m.term);
    expect(terms).toContain('CSS Custom Highlight API');
    expect(terms).toContain('Speculative Decoding');
    expect(terms).not.toContain('The CSS Custom Highlight');
    expect(terms).not.toContain('CSS');
    expect(terms).not.toContain('Custom');
  });

  it('truncates sentence context snippet to <= 200 chars', () => {
    const longText = `开头说明。${'这是一个非常长的技术背景描述句，'.repeat(20)}核心术语 KV Cache 在这里出现。${'后续解释文本非常长，'.repeat(20)}`;
    document.body.innerHTML = `<p id="long">${longText}</p>`;
    const textNode = document.getElementById('long')!.firstChild!;
    const idx = longText.indexOf('KV Cache');
    const range = document.createRange();
    range.setStart(textNode, idx);
    range.setEnd(textNode, idx + 'KV Cache'.length);

    const snippet = extractSentenceContext(range, 200);
    expect(snippet.length).toBeLessThanOrEqual(200);
    expect(snippet).toContain('KV Cache');
  });
});

describe('Wiki / MDN resolver & 7-day Dexie cache', () => {
  let db: TermTrailDb;

  beforeEach(async () => {
    db = new TermTrailDb(`wiki-mdn-test-${Math.random()}`);
    await db.open();
  });

  afterEach(async () => {
    db.close();
    await db.delete();
  });

  it('routes Web API terms to MDN, caches hits in Dexie, and does not cache 404 misses', async () => {
    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      if (url.includes('developer.mozilla.org/api/v1/search')) {
        return new Response(
          JSON.stringify({
            documents: [
              {
                title: 'CSS Custom Highlight API',
                mdn_url: '/en-US/docs/Web/API/CSS_Custom_Highlight_API',
                summary:
                  'The CSS Custom Highlight API provides a mechanism for styling arbitrary text ranges on a document. It avoids mutating the DOM.',
              },
            ],
          }),
          { status: 200 }
        );
      }
      return new Response('', { status: 404 });
    });

    const first = await resolveTermFromWikiMdn(
      {
        term: 'CSS Custom Highlight API',
        contextSnippet: 'We use CSS Custom Highlight API for rendering.',
        url: 'https://example.com/post',
      },
      { db, fetchImpl: fetchMock, now: () => 1_700_000_000_000 }
    );
    expect(first.cached).toBe(false);
    expect(first.sources[0]?.url).toContain('developer.mozilla.org');
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const second = await resolveTermFromWikiMdn(
      {
        term: 'CSS Custom Highlight API',
        contextSnippet: 'We use CSS Custom Highlight API for rendering.',
        url: 'https://example.com/post',
      },
      { db, fetchImpl: fetchMock, now: () => 1_700_000_010_000 }
    );
    expect(second.cached).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1); // served from Dexie cache

    // Miss fallback should NOT be persisted into termCache.
    const missFetch = vi.fn<typeof fetch>(async () => new Response('', { status: 404 }));
    const miss = await resolveTermFromWikiMdn(
      {
        term: '不存在的术语XYZ',
        contextSnippet: 'Test miss fallback.',
        url: 'https://example.com',
      },
      { db, fetchImpl: missFetch, now: () => 1_700_000_020_000 }
    );
    expect(miss.cached).toBe(false);
    expect(miss.sources).toEqual([]);
    expect(miss.explanation).toContain('组内搜索深挖');
    expect(await db.termCache.count()).toBe(1); // only the valid MDN hit
  });
});
