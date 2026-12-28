// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import {
  captureTextQuoteSelector,
  resolveTextQuoteSelector,
} from '../src/shared/text-quote-anchor';

describe('W3C TextQuoteSelector anchoring & re-anchoring', () => {
  it('re-anchors accurately after prepending and deleting earlier paragraphs', () => {
    document.body.innerHTML = `
      <article id="post">
        <p>First introductory paragraph that will be edited.</p>
        <p>In modern inference engines, <span id="target">PagedAttention</span> manages KV Cache memory in non-contiguous blocks.</p>
        <p>Closing paragraph.</p>
      </article>
    `;
    const root = document.getElementById('post')!;
    const targetText = document.getElementById('target')!.firstChild!;
    const range = document.createRange();
    range.setStart(targetText, 0);
    range.setEnd(targetText, 'PagedAttention'.length);

    const selector = captureTextQuoteSelector(range, root);
    expect(selector).not.toBeNull();
    expect(selector?.exact).toBe('PagedAttention');
    expect(selector?.prefix.length).toBeGreaterThan(10);
    expect(selector?.suffix.length).toBeGreaterThan(10);

    // Mutate earlier sections heavily: remove first paragraph, prepend two new ones.
    root.removeChild(root.firstElementChild!);
    const pA = document.createElement('p');
    pA.textContent = 'Added breaking update banner at the very top of the article.';
    const pB = document.createElement('p');
    pB.textContent = 'Second inserted paragraph with extra words and timestamps.';
    root.prepend(pA, pB);

    const resolved = resolveTextQuoteSelector(selector!, root);
    expect(resolved).not.toBeNull();
    expect(resolved?.toString()).toBe('PagedAttention');
  });

  it('disambiguates duplicate occurrences using prefix and suffix context', () => {
    document.body.innerHTML = `
      <article id="dup">
        <p>Graphics hardware uses Cache to accelerate texture sampling quickly.</p>
        <p>LLM serving stores attention states in KV Cache blocks across layers.</p>
      </article>
    `;
    const root = document.getElementById('dup')!;
    const secondP = root.querySelectorAll('p')[1]!;
    const textNode = secondP.firstChild!;
    const idx = (textNode.textContent ?? '').indexOf('Cache');
    const range = document.createRange();
    range.setStart(textNode, idx);
    range.setEnd(textNode, idx + 5);

    const selector = captureTextQuoteSelector(range, root);
    expect(selector?.exact).toBe('Cache');

    const resolved = resolveTextQuoteSelector(selector!, root);
    expect(resolved).not.toBeNull();
    expect(resolved?.startContainer.parentElement).toBe(secondP);
  });

  it('returns null gracefully when exact quote no longer exists', () => {
    document.body.innerHTML = '<article id="gone"><p>Completely different text.</p></article>';
    const root = document.getElementById('gone')!;
    const resolved = resolveTextQuoteSelector(
      { type: 'TextQuoteSelector', exact: 'MissingTermXYZ', prefix: 'a', suffix: 'b' },
      root
    );
    expect(resolved).toBeNull();
  });
});
