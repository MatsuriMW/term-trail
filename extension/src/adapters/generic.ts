import Defuddle from 'defuddle';
import type { AnchorIdentity, SiteAdapter } from '../shared/models';
import { extractSentenceContext } from '../shared/term-scanner';

const PREFERRED_ROOT_SELECTORS = [
  '#mw-content-text .mw-parser-output',
  '.markdown-body',
  'article',
  'main',
  '[role="main"]',
] as const;

const CJK_CHAR_PATTERN = /[\u4e00-\u9fff]/g;
const FORM_CONTROL_SELECTOR = 'input, select, textarea, button';

export function passesDensityGate(doc: Document): boolean {
  const body = doc.body;
  if (!body) return false;

  // Clone before calling Defuddle so host DOM (React/Vue hydration) is never mutated.
  const cloned = doc.cloneNode(true) as Document;
  let parsedContentText = '';
  let wordCount = 0;

  try {
    const result = new Defuddle(cloned, { url: doc.location?.href ?? '' }).parse();
    const rawHtml = result?.content ?? '';
    const temp = cloned.createElement('div');
    temp.innerHTML = rawHtml;
    parsedContentText = (temp.textContent ?? '').replace(/\s+/g, ' ').trim();
    wordCount = typeof result?.wordCount === 'number' ? result.wordCount : 0;
  } catch {
    parsedContentText = (cloned.body?.textContent ?? '').replace(/\s+/g, ' ').trim();
  }

  if (!parsedContentText) return false;

  const cjkCount = (parsedContentText.match(CJK_CHAR_PATTERN) ?? []).length;
  const hasEnoughText =
    wordCount >= 60 || cjkCount >= 100 || parsedContentText.length >= 280;
  if (!hasEnoughText) {
    return false;
  }

  const rootForFormCheck =
    body.querySelector('article, main, [role="main"]') ?? body;
  const formControls = rootForFormCheck.querySelectorAll(FORM_CONTROL_SELECTOR).length;
  const paragraphs = rootForFormCheck.querySelectorAll('p').length;
  // Stay quiet on admin dashboards / heavy form apps with few prose paragraphs.
  if (formControls >= 8 && paragraphs < 3) {
    return false;
  }

  return true;
}

export class GenericAdapter implements SiteAdapter {
  readonly id = 'generic';
  private readonly doc: Document;
  private observer: IntersectionObserver | null = null;
  private visibleBlocks = new Set<Element>();
  private observing = false;

  constructor(doc: Document = document) {
    this.doc = doc;
  }

  match(url: URL): boolean {
    return url.protocol === 'http:' || url.protocol === 'https:';
  }

  shouldActivate(): boolean {
    return passesDensityGate(this.doc);
  }

  private findContainerRoots(): Element[] {
    for (const selector of PREFERRED_ROOT_SELECTORS) {
      const match = this.doc.querySelector(selector);
      if (match && (match.textContent?.trim().length ?? 0) >= 120) {
        return [match];
      }
    }

    const candidates = Array.from(this.doc.querySelectorAll('section, div')).filter(
      (el) => el.querySelectorAll(':scope > p').length >= 2
    );
    let best: Element | null = null;
    let bestLen = 0;
    for (const candidate of candidates) {
      const len = Array.from(candidate.querySelectorAll(':scope > p')).reduce(
        (sum, p) => sum + (p.textContent?.trim().length ?? 0),
        0
      );
      if (len > bestLen) {
        bestLen = len;
        best = candidate;
      }
    }
    return best ? [best] : this.doc.body ? [this.doc.body] : [];
  }

  getReadableRoots(): Element[] {
    if (this.observing) {
      for (const el of this.visibleBlocks) {
        if (!el.isConnected) {
          this.visibleBlocks.delete(el);
        }
      }
      return Array.from(this.visibleBlocks);
    }
    return this.findContainerRoots();
  }

  observeDynamicContent(onChange: () => void): () => void {
    this.dispose();
    const roots = this.findContainerRoots();
    const blocks: Element[] = [];
    for (const root of roots) {
      const found = root.querySelectorAll('p, li, blockquote, dd');
      if (found.length > 0) {
        blocks.push(...Array.from(found));
      } else {
        blocks.push(root);
      }
    }

    this.observing = true;

    if (typeof IntersectionObserver !== 'function') {
      for (const block of blocks) {
        this.visibleBlocks.add(block);
      }
      onChange();
      return () => this.dispose();
    }

    this.observer = new IntersectionObserver(
      (entries) => {
        let changed = false;
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          if (!this.visibleBlocks.has(entry.target)) {
            this.visibleBlocks.add(entry.target);
            changed = true;
          }
          this.observer?.unobserve(entry.target);
        }
        if (changed) {
          onChange();
        }
      },
      { rootMargin: '200px 0px' }
    );

    for (const block of blocks) {
      this.observer.observe(block);
    }

    return () => this.dispose();
  }

  resolveAnchorIdentity(): AnchorIdentity {
    const canonicalLink = this.doc
      .querySelector<HTMLLinkElement>('link[rel="canonical"]')
      ?.href;
    const url = canonicalLink || this.doc.location?.href || '';
    return {
      canonicalUrl: url,
      title: this.doc.title || url,
      scopeId: 'page',
      isMultiTopicFeed: false,
    };
  }

  extractRichContext(range: Range): string {
    return extractSentenceContext(range, 200);
  }

  shouldInterceptClick(): boolean {
    return false;
  }

  dispose(): void {
    if (this.observer) {
      this.observer.disconnect();
      this.observer = null;
    }
    this.visibleBlocks.clear();
    this.observing = false;
  }
}
