import type { AnchorIdentity, SiteAdapter } from '../shared/models';
import { extractSentenceContext } from '../shared/term-scanner';

const X_HOST_PATTERN = /(^|\.)(x|twitter)\.com$/i;
const STATUS_PATH_PATTERN = /^\/([^/]+)\/status\/(\d+)/;
const ARTICLE_PATH_PATTERN = /^\/[^/]+\/article\/\d+/;
const STATUS_LINK_PATTERN = /^\/([^/]+)\/status\/(\d+)/;

const TWEET_SELECTOR = 'article[data-testid="tweet"]';
const TWEET_TEXT_SELECTOR = '[data-testid="tweetText"]';
const ARTICLE_VIEW_SELECTOR = '[data-testid="twitterArticleReadView"]';
const ARTICLE_BLOCK_SELECTOR = 'p, li, blockquote, h2, h3';
const SHOW_MORE_SELECTOR = '[data-testid="tweet-text-show-more-link"]';

function cleanText(raw: string | null | undefined): string {
  return (raw ?? '').replace(/\s+/g, ' ').trim();
}

function isInsideQuote(el: Element, article: Element): boolean {
  const quoteContainer = el.closest('[data-testid="quoteTweet"]');
  if (quoteContainer && article.contains(quoteContainer)) {
    return true;
  }
  let cur: Element | null = el.parentElement;
  while (cur && cur !== article) {
    if (cur.getAttribute('role') === 'link' && cur.querySelector(TWEET_TEXT_SELECTOR)) {
      return true;
    }
    cur = cur.parentElement;
  }
  return false;
}

function extractTweetHandleAndStatus(
  article: Element
): { handle: string; statusId: string } | null {
  const anchors = Array.from(
    article.querySelectorAll<HTMLAnchorElement>('a[href*="/status/"]')
  ).filter((a) => !isInsideQuote(a, article));

  // Prefer the timestamp anchor, which is X's canonical permalink for the tweet.
  const ordered = [
    ...anchors.filter((a) => Boolean(a.querySelector('time'))),
    ...anchors.filter((a) => !a.querySelector('time')),
  ];

  for (const anchor of ordered) {
    let pathname = '';
    try {
      pathname = new URL(anchor.getAttribute('href') ?? '', 'https://x.com').pathname;
    } catch {
      continue;
    }
    const match = STATUS_LINK_PATTERN.exec(pathname);
    if (match?.[1] && match[2]) {
      return { handle: match[1], statusId: match[2] };
    }
  }

  return null;
}

function getMainTweetTextEl(article: Element): Element | null {
  const all = Array.from(article.querySelectorAll(TWEET_TEXT_SELECTOR));
  return all.find((el) => !isInsideQuote(el, article)) ?? all[0] ?? null;
}

function getQuoteTweetTextEl(article: Element): Element | null {
  const explicit = article.querySelector(
    `[data-testid="quoteTweet"] ${TWEET_TEXT_SELECTOR}`
  );
  if (explicit) return explicit;
  const all = Array.from(article.querySelectorAll(TWEET_TEXT_SELECTOR));
  const main = getMainTweetTextEl(article);
  return all.find((el) => el !== main && isInsideQuote(el, article)) ?? null;
}

function truncateText(text: string, maxLen: number): string {
  if (maxLen <= 0) return '';
  const chars = Array.from(text);
  if (chars.length <= maxLen) return text;
  return `${chars.slice(0, Math.max(1, maxLen - 1)).join('')}…`;
}

export class XTwitterAdapter implements SiteAdapter {
  readonly id = 'x-twitter';
  private readonly doc: Document;
  private intersectionObserver: IntersectionObserver | null = null;
  private mutationObserver: MutationObserver | null = null;
  private observedTargets = new WeakSet<Element>();
  private visibleBlocks = new Set<Element>();
  private debounceTimer: number | null = null;
  private observing = false;

  constructor(doc: Document = document) {
    this.doc = doc;
  }

  match(url: URL): boolean {
    return (
      (url.protocol === 'http:' || url.protocol === 'https:') &&
      X_HOST_PATTERN.test(url.hostname)
    );
  }

  shouldActivate(): boolean {
    return true;
  }

  private getCurrentUrl(): URL {
    try {
      const href =
        this.doc.defaultView?.location?.href ??
        this.doc.location?.href ??
        'https://x.com/home';
      return new URL(href);
    } catch {
      return new URL('https://x.com/home');
    }
  }

  private isArticleMode(): boolean {
    const pathname = this.getCurrentUrl().pathname;
    if (ARTICLE_PATH_PATTERN.test(pathname)) {
      return true;
    }
    return Boolean(this.doc.querySelector(ARTICLE_VIEW_SELECTOR));
  }

  private getStatusPageRoot(): { author: string; statusId: string } | null {
    const match = STATUS_PATH_PATTERN.exec(this.getCurrentUrl().pathname);
    if (!match?.[1] || !match[2]) return null;
    return { author: match[1], statusId: match[2] };
  }

  private collectCandidateBlocks(): Element[] {
    if (this.isArticleMode()) {
      const articleView = this.doc.querySelector(ARTICLE_VIEW_SELECTOR);
      if (articleView) {
        const blocks = Array.from(articleView.querySelectorAll(ARTICLE_BLOCK_SELECTOR));
        if (blocks.length > 0) return blocks;
        return [articleView];
      }
    }
    return Array.from(this.doc.querySelectorAll(TWEET_TEXT_SELECTOR));
  }

  getReadableRoots(): Element[] {
    if (!this.observing) {
      return this.collectCandidateBlocks();
    }
    for (const el of this.visibleBlocks) {
      if (!el.isConnected) {
        this.visibleBlocks.delete(el);
      }
    }
    return Array.from(this.visibleBlocks);
  }

  observeDynamicContent(onChange: () => void): () => void {
    this.dispose();
    this.observing = true;

    const scheduleChange = (): void => {
      if (this.debounceTimer !== null) {
        window.clearTimeout(this.debounceTimer);
      }
      this.debounceTimer = window.setTimeout(() => {
        this.debounceTimer = null;
        onChange();
      }, 40);
    };

    const registerCandidates = (): boolean => {
      const candidates = this.collectCandidateBlocks();
      let changed = false;

      if (typeof IntersectionObserver !== 'function') {
        for (const el of candidates) {
          if (!this.visibleBlocks.has(el)) {
            this.visibleBlocks.add(el);
            changed = true;
          }
        }
        return changed;
      }

      for (const el of candidates) {
        if (!this.observedTargets.has(el)) {
          this.observedTargets.add(el);
          this.intersectionObserver?.observe(el);
        }
      }
      return changed;
    };

    if (typeof IntersectionObserver === 'function') {
      this.intersectionObserver = new IntersectionObserver(
        (entries) => {
          let changed = false;
          for (const entry of entries) {
            if (!entry.target.isConnected) {
              if (this.visibleBlocks.delete(entry.target)) {
                changed = true;
              }
              this.intersectionObserver?.unobserve(entry.target);
              continue;
            }
            if (entry.isIntersecting) {
              if (!this.visibleBlocks.has(entry.target)) {
                this.visibleBlocks.add(entry.target);
                changed = true;
              }
            } else if (this.visibleBlocks.delete(entry.target)) {
              changed = true;
            }
          }
          if (changed) {
            scheduleChange();
          }
        },
        { rootMargin: '300px 0px' }
      );
    }

    if (typeof MutationObserver === 'function' && this.doc.body) {
      this.mutationObserver = new MutationObserver((records) => {
        const added = registerCandidates();
        let textOrRemovalChanged = false;
        for (const rec of records) {
          if (rec.type === 'characterData') {
            textOrRemovalChanged = true;
            break;
          }
          if (rec.type === 'childList') {
            if (rec.removedNodes.length > 0) {
              textOrRemovalChanged = true;
              break;
            }
            for (let i = 0; i < rec.addedNodes.length; i++) {
              const node = rec.addedNodes[i];
              if (
                node instanceof Element &&
                (node.matches(TWEET_TEXT_SELECTOR) ||
                  node.matches(TWEET_SELECTOR) ||
                  node.matches(ARTICLE_VIEW_SELECTOR) ||
                  Boolean(node.closest(TWEET_TEXT_SELECTOR)) ||
                  Boolean(node.querySelector(`${TWEET_TEXT_SELECTOR}, ${ARTICLE_VIEW_SELECTOR}`)))
              ) {
                textOrRemovalChanged = true;
                break;
              }
            }
          }
          if (textOrRemovalChanged) break;
        }
        if (added || textOrRemovalChanged) {
          scheduleChange();
        }
      });

      this.mutationObserver.observe(this.doc.body, {
        childList: true,
        subtree: true,
        characterData: true,
      });
    }

    const initialChanged = registerCandidates();
    if (initialChanged) {
      onChange();
    }

    return () => this.dispose();
  }

  resolveAnchorIdentity(el: Element): AnchorIdentity {
    const currentUrl = this.getCurrentUrl();

    if (this.isArticleMode()) {
      const articleTitle =
        cleanText(
          this.doc.querySelector(`${ARTICLE_VIEW_SELECTOR} h1, ${ARTICLE_VIEW_SELECTOR} h2`)
            ?.textContent
        ) || this.doc.title || currentUrl.href;
      const articleMatch = /^\/[^/]+\/article\/(\d+)/.exec(currentUrl.pathname);
      return {
        canonicalUrl: currentUrl.href,
        title: articleTitle,
        scopeId: articleMatch?.[1] ? `article:${articleMatch[1]}` : 'article:page',
        isMultiTopicFeed: false,
      };
    }

    const statusRoot = this.getStatusPageRoot();
    const article = el.closest(TWEET_SELECTOR);
    const meta = article ? extractTweetHandleAndStatus(article) : null;
    const tweetPreview = article
      ? truncateText(cleanText(getMainTweetTextEl(article)?.textContent), 28)
      : '';

    if (statusRoot) {
      const sameAuthor =
        !meta || meta.handle.toLowerCase() === statusRoot.author.toLowerCase();
      if (sameAuthor) {
        return {
          canonicalUrl: `https://x.com/${statusRoot.author}/status/${statusRoot.statusId}`,
          title: tweetPreview
            ? `@${statusRoot.author}：${tweetPreview}`
            : this.doc.title || `@${statusRoot.author}`,
          scopeId: `status:${statusRoot.statusId}`,
          isMultiTopicFeed: false,
        };
      }
      if (meta) {
        return {
          canonicalUrl: `https://x.com/${meta.handle}/status/${meta.statusId}`,
          title: tweetPreview
            ? `@${meta.handle}：${tweetPreview}`
            : `@${meta.handle}`,
          scopeId: `status:${meta.statusId}`,
          isMultiTopicFeed: false,
        };
      }
    }

    // Multi-topic feed mode (x.com/home, explore, search, profile timelines)
    if (meta) {
      return {
        canonicalUrl: `https://x.com/${meta.handle}/status/${meta.statusId}`,
        title: tweetPreview
          ? `@${meta.handle}：${tweetPreview}`
          : `@${meta.handle}`,
        scopeId: `status:${meta.statusId}`,
        isMultiTopicFeed: true,
      };
    }

    return {
      canonicalUrl: currentUrl.href,
      title: this.doc.title || currentUrl.href,
      scopeId: 'x-page',
      isMultiTopicFeed: true,
    };
  }

  extractRichContext(range: Range): string {
    const startEl =
      range.startContainer.nodeType === Node.ELEMENT_NODE
        ? (range.startContainer as Element)
        : range.startContainer.parentElement;

    if (!startEl || this.isArticleMode()) {
      return extractSentenceContext(range, 200);
    }

    const article = startEl.closest(TWEET_SELECTOR);
    if (!article) {
      return extractSentenceContext(range, 200);
    }

    const mainText = cleanText(getMainTweetTextEl(article)?.textContent) ||
      extractSentenceContext(range, 200);

    const parts: string[] = [];

    // 1. Append Quote Tweet context when present inside the same tweet card.
    const quoteText = cleanText(getQuoteTweetTextEl(article)?.textContent);
    if (quoteText && !mainText.includes(quoteText)) {
      parts.push(`引用：${quoteText}`);
    }

    // 2. In a Thread page, append the root tweet context for same-author follow-up posts.
    const statusRoot = this.getStatusPageRoot();
    if (statusRoot) {
      const currentMeta = extractTweetHandleAndStatus(article);
      if (
        currentMeta &&
        currentMeta.statusId !== statusRoot.statusId &&
        currentMeta.handle.toLowerCase() === statusRoot.author.toLowerCase()
      ) {
        const allTweets = Array.from(this.doc.querySelectorAll(TWEET_SELECTOR));
        const rootArticle = allTweets.find((item) => {
          const m = extractTweetHandleAndStatus(item);
          return m?.statusId === statusRoot.statusId;
        });
        if (rootArticle && rootArticle !== article) {
          const rootText = cleanText(getMainTweetTextEl(rootArticle)?.textContent);
          if (rootText) {
            parts.push(`首楼：${rootText}`);
          }
        }
      }
    }

    if (parts.length === 0) {
      return truncateText(mainText, 200);
    }

    const suffix = `｜${parts.join('｜')}`;
    const maxMain = Math.max(72, 200 - Math.min(88, Array.from(suffix).length));
    const trimmedMain = truncateText(mainText, maxMain);
    const remaining = 200 - Array.from(trimmedMain).length - 1;
    if (remaining <= 6) {
      return truncateText(trimmedMain, 200);
    }
    const trimmedExtra = truncateText(parts.join('｜'), remaining);
    return `${trimmedMain}｜${trimmedExtra}`;
  }

  shouldInterceptClick(e: MouseEvent): boolean {
    if (this.isArticleMode()) {
      return false;
    }
    const target = e.target as Element | null;
    if (!target) return false;
    if (
      target.closest(
        `a, button, input, textarea, select, [contenteditable="true"], ${SHOW_MORE_SELECTOR}`
      )
    ) {
      return false;
    }
    return Boolean(target.closest(TWEET_SELECTOR));
  }

  dispose(): void {
    if (this.debounceTimer !== null) {
      window.clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    if (this.intersectionObserver) {
      this.intersectionObserver.disconnect();
      this.intersectionObserver = null;
    }
    if (this.mutationObserver) {
      this.mutationObserver.disconnect();
      this.mutationObserver = null;
    }
    this.observedTargets = new WeakSet<Element>();
    this.visibleBlocks.clear();
    this.observing = false;
  }
}
