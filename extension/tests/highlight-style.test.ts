import { afterEach, describe, expect, it } from 'vitest';
import {
  HIGHLIGHT_STYLE_ATTR,
  TERM_HIGHLIGHT_NAME,
  injectHighlightStyles,
  removeHighlightStyles,
} from '../src/shared/highlight-style';

describe('Light DOM highlight style injection', () => {
  afterEach(() => {
    removeHighlightStyles(document);
  });

  it('injects ::highlight(term-trail-hl) into adoptedStyleSheets idempotently when supported', () => {
    const fakeSheetInstances: Array<{ text: string }> = [];
    class MockCSSStyleSheet {
      text = '';
      replaceSync(css: string) {
        this.text = css;
        fakeSheetInstances.push(this);
      }
    }

    const originalSheet = globalThis.CSSStyleSheet;
    const originalDescriptor = Object.getOwnPropertyDescriptor(
      document,
      'adoptedStyleSheets'
    );

    let adopted: unknown[] = [];
    Object.defineProperty(globalThis, 'CSSStyleSheet', {
      configurable: true,
      value: MockCSSStyleSheet,
    });
    Object.defineProperty(document, 'adoptedStyleSheets', {
      configurable: true,
      get: () => adopted,
      set: (value: unknown[]) => {
        adopted = value;
      },
    });

    try {
      expect(injectHighlightStyles(document)).toBe('adopted');
      expect(injectHighlightStyles(document)).toBe('adopted');
      expect(adopted).toHaveLength(1);
      expect(fakeSheetInstances[0]?.text).toContain(
        `::highlight(${TERM_HIGHLIGHT_NAME})`
      );
      expect(fakeSheetInstances[0]?.text).toContain(
        'rgba(36, 82, 122, 0.72)'
      );

      removeHighlightStyles(document);
      expect(adopted).toHaveLength(0);
    } finally {
      Object.defineProperty(globalThis, 'CSSStyleSheet', {
        configurable: true,
        value: originalSheet,
      });
      if (originalDescriptor) {
        Object.defineProperty(document, 'adoptedStyleSheets', originalDescriptor);
      } else {
        delete (document as { adoptedStyleSheets?: unknown }).adoptedStyleSheets;
      }
    }
  });

  it('falls back to a single Light DOM <style> tag when adoptedStyleSheets is unavailable', () => {
    const doc = document.implementation.createHTMLDocument('Fallback');
    const mode1 = injectHighlightStyles(doc);
    const mode2 = injectHighlightStyles(doc);

    expect(mode1).toBe('style-tag');
    expect(mode2).toBe('style-tag');
    const tags = doc.querySelectorAll(`style[${HIGHLIGHT_STYLE_ATTR}]`);
    expect(tags).toHaveLength(1);
    expect(tags[0]?.textContent).toContain(`::highlight(${TERM_HIGHLIGHT_NAME})`);

    removeHighlightStyles(doc);
    expect(doc.querySelectorAll(`style[${HIGHLIGHT_STYLE_ATTR}]`)).toHaveLength(0);
  });
});
