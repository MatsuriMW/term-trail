import { afterEach, describe, expect, it, vi } from 'vitest';
import { XTwitterAdapter } from '../src/adapters/x-twitter';
import { scanBlockForTerms } from '../src/shared/term-scanner';

function setLocation(url: string): void {
  const parsed = new URL(url);
  Object.defineProperty(window, 'location', {
    configurable: true,
    value: parsed,
  });
}

describe('XTwitterAdapter', () => {
  afterEach(() => {
    document.body.innerHTML = '';
    setLocation('http://localhost/');
  });

  it('matches x.com and twitter.com hosts only', () => {
    const adapter = new XTwitterAdapter(document);
    expect(adapter.match(new URL('https://x.com/home'))).toBe(true);
    expect(adapter.match(new URL('https://twitter.com/karpathy/status/1'))).toBe(true);
    expect(adapter.match(new URL('https://mobile.x.com/home'))).toBe(true);
    expect(adapter.match(new URL('https://example.com/x.com'))).toBe(false);
  });

  it('resolves canonical /status/<id> per tweet in x.com/home and ignores Quote Tweet links', () => {
    setLocation('https://x.com/home');
    document.body.innerHTML = `
      <article data-testid="tweet" id="t1">
        <a href="/alice/status/111"><time datetime="2026-12-28">2h</time></a>
        <div data-testid="tweetText">我们在长上下文推理中使用 PagedAttention 优化 KV Cache。</div>
        <div data-testid="quoteTweet">
          <a href="/bob/status/999"><time datetime="2026-12-27">1d</time></a>
          <div data-testid="tweetText">H100 实测 32k 上下文下碎片率接近 55%。</div>
        </div>
        <button data-testid="tweet-text-show-more-link">显示更多</button>
      </article>
      <article data-testid="tweet" id="t2">
        <a href="/macro/status/222"><time datetime="2026-12-28">30m</time></a>
        <div data-testid="tweetText">美债收益率曲线倒挂收窄，关注基差交易杠杆。</div>
      </article>
    `;

    const adapter = new XTwitterAdapter(document);
    const t1Text = document.querySelector('#t1 [data-testid="tweetText"]')!;
    const t2Text = document.querySelector('#t2 [data-testid="tweetText"]')!;

    const a1 = adapter.resolveAnchorIdentity(t1Text);
    const a2 = adapter.resolveAnchorIdentity(t2Text);

    expect(a1.canonicalUrl).toBe('https://x.com/alice/status/111');
    expect(a1.scopeId).toBe('status:111');
    expect(a1.isMultiTopicFeed).toBe(true);
    expect(a1.title).toContain('@alice：');

    expect(a2.canonicalUrl).toBe('https://x.com/macro/status/222');
    expect(a2.scopeId).toBe('status:222');
    expect(a2.isMultiTopicFeed).toBe(true);

    // Rich context includes Quote Tweet and stays <= 200 chars.
    const range = document.createRange();
    range.selectNodeContents(t1Text);
    const ctx = adapter.extractRichContext(range);
    expect(ctx).toContain('PagedAttention');
    expect(ctx).toContain('引用：H100 实测 32k 上下文');
    expect(Array.from(ctx).length).toBeLessThanOrEqual(200);

    // Intercept clicks on tweet text, not on links or Show More button.
    const textClick = new MouseEvent('click', { bubbles: true });
    Object.defineProperty(textClick, 'target', { value: t1Text });
    expect(adapter.shouldInterceptClick(textClick)).toBe(true);

    const moreBtn = document.querySelector('[data-testid="tweet-text-show-more-link"]')!;
    const moreClick = new MouseEvent('click', { bubbles: true });
    Object.defineProperty(moreClick, 'target', { value: moreBtn });
    expect(adapter.shouldInterceptClick(moreClick)).toBe(false);

    const linkEl = document.querySelector('#t1 a[href="/alice/status/111"]')!;
    const linkClick = new MouseEvent('click', { bubbles: true });
    Object.defineProperty(linkClick, 'target', { value: linkEl });
    expect(adapter.shouldInterceptClick(linkClick)).toBe(false);
  });

  it('shares root node across same-author Thread tweets and appends first-tweet context', () => {
    setLocation('https://x.com/alice/status/100');
    document.body.innerHTML = `
      <article data-testid="tweet" id="root">
        <a href="/alice/status/100"><time>1h</time></a>
        <div data-testid="tweetText">Thread 首楼：聊一下端侧推理管线与显存分页。</div>
      </article>
      <article data-testid="tweet" id="reply-same">
        <a href="/alice/status/101"><time>59m</time></a>
        <div data-testid="tweetText">第二楼补充 Speculative Decoding 与 FP8 量化。</div>
      </article>
      <article data-testid="tweet" id="reply-other">
        <a href="/charlie/status/102"><time>40m</time></a>
        <div data-testid="tweetText">他者回复：KV Cache 压缩也值得测。</div>
      </article>
    `;

    const adapter = new XTwitterAdapter(document);
    const sameAuthorEl = document.querySelector('#reply-same [data-testid="tweetText"]')!;
    const otherAuthorEl = document.querySelector('#reply-other [data-testid="tweetText"]')!;

    const sameAnchor = adapter.resolveAnchorIdentity(sameAuthorEl);
    expect(sameAnchor.canonicalUrl).toBe('https://x.com/alice/status/100');
    expect(sameAnchor.scopeId).toBe('status:100');
    expect(sameAnchor.isMultiTopicFeed).toBe(false);

    const otherAnchor = adapter.resolveAnchorIdentity(otherAuthorEl);
    expect(otherAnchor.canonicalUrl).toBe('https://x.com/charlie/status/102');
    expect(otherAnchor.scopeId).toBe('status:102');

    const range = document.createRange();
    range.selectNodeContents(sameAuthorEl);
    const ctx = adapter.extractRichContext(range);
    expect(ctx).toContain('Speculative Decoding');
    expect(ctx).toContain('首楼：');
    expect(Array.from(ctx).length).toBeLessThanOrEqual(200);
  });

  it('switches to Article mode for X Articles and disables card click interception', () => {
    setLocation('https://x.com/ai_systems/article/20261201');
    document.body.innerHTML = `
      <div data-testid="twitterArticleReadView">
        <h1>端侧 AI 时代的信息检索流重构</h1>
        <p id="ap">利用 CSS Custom Highlight API 在绘制层无侵入渲染术语标注。</p>
      </div>
    `;

    const adapter = new XTwitterAdapter(document);
    const p = document.getElementById('ap')!;
    const anchor = adapter.resolveAnchorIdentity(p);
    expect(anchor.scopeId).toBe('article:20261201');
    expect(anchor.isMultiTopicFeed).toBe(false);
    expect(anchor.title).toBe('端侧 AI 时代的信息检索流重构');

    const click = new MouseEvent('click', { bubbles: true });
    Object.defineProperty(click, 'target', { value: p });
    expect(adapter.shouldInterceptClick(click)).toBe(false);
    expect(adapter.getReadableRoots()).toEqual([p]);
  });

  it('cleans recycled virtual-scroll nodes and detects Show More expansion', async () => {
    setLocation('https://x.com/home');
    document.body.innerHTML = `
      <article data-testid="tweet" id="vt1">
        <a href="/alice/status/333"><time>10m</time></a>
        <div data-testid="tweetText">Short text with PagedAttention.</div>
      </article>
    `;

    const origIO = globalThis.IntersectionObserver;
    // Simulate environment without IO so observeDynamicContent synchronously registers candidates.
    (globalThis as { IntersectionObserver?: unknown }).IntersectionObserver = undefined;

    try {
      const adapter = new XTwitterAdapter(document);
      const onChange = vi.fn();
      const dispose = adapter.observeDynamicContent(onChange);

      const textEl = document.querySelector('#vt1 [data-testid="tweetText"]')!;
      expect(adapter.getReadableRoots()).toContain(textEl);

      // Expand "Show more" content dynamically
      textEl.textContent = 'Short text with PagedAttention and Speculative Decoding plus KV Cache.';
      const expandedTerms = scanBlockForTerms(textEl, new Set(), { maxPerBlock: 4 });
      expect(expandedTerms.map((t) => t.term)).toContain('Speculative Decoding');

      // Recycle virtual-scroll tweet DOM node
      document.getElementById('vt1')!.remove();
      expect(adapter.getReadableRoots()).toHaveLength(0);

      dispose();
    } finally {
      globalThis.IntersectionObserver = origIO;
    }
  });
});
