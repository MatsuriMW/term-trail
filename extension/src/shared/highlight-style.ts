export const TERM_HIGHLIGHT_NAME = 'term-trail-hl';
export const TERM_HIGHLIGHT_ACTIVE_NAME = 'term-trail-hl-active';
export const TERM_HIGHLIGHT_NOTE_NAME = 'term-trail-hl-note';
export const TERM_HIGHLIGHT_BLINDSPOT_NAME = 'term-trail-hl-blindspot';
export const HIGHLIGHT_STYLE_ATTR = 'data-term-trail-hl';

export const HIGHLIGHT_STYLES_CSS = `
::highlight(${TERM_HIGHLIGHT_NAME}) {
  text-decoration: underline dotted rgba(36, 82, 122, 0.72);
  text-decoration-thickness: 1.5px;
  text-underline-offset: 3px;
  background-color: rgba(36, 82, 122, 0.06);
}

::highlight(${TERM_HIGHLIGHT_BLINDSPOT_NAME}) {
  text-decoration: underline solid rgba(159, 57, 37, 0.82);
  text-decoration-thickness: 2px;
  text-underline-offset: 3px;
  background-color: rgba(159, 57, 37, 0.08);
}

::highlight(${TERM_HIGHLIGHT_NOTE_NAME}) {
  text-decoration: underline solid rgba(159, 57, 37, 0.85);
  text-decoration-thickness: 1.5px;
  text-underline-offset: 3px;
  background-color: rgba(159, 57, 37, 0.08);
}

::highlight(${TERM_HIGHLIGHT_ACTIVE_NAME}) {
  text-decoration: underline solid rgba(36, 82, 122, 0.96);
  text-decoration-thickness: 1.5px;
  text-underline-offset: 3px;
  background-color: rgba(36, 82, 122, 0.17);
}
`.trim();

const adoptedSheetByDoc = new WeakMap<Document, CSSStyleSheet>();

/**
 * ::highlight() only matches host document TextNodes when declared in Light DOM
 * (not inside a Shadow Root). Prefer adoptedStyleSheets to avoid polluting head.
 */
export function injectHighlightStyles(
  doc: Document = document
): 'adopted' | 'style-tag' {
  const existingSheet = adoptedSheetByDoc.get(doc);
  if (existingSheet && Array.isArray(doc.adoptedStyleSheets)) {
    if (!doc.adoptedStyleSheets.includes(existingSheet)) {
      doc.adoptedStyleSheets = [...doc.adoptedStyleSheets, existingSheet];
    }
    return 'adopted';
  }

  try {
    if (
      typeof CSSStyleSheet === 'function' &&
      'replaceSync' in CSSStyleSheet.prototype &&
      'adoptedStyleSheets' in doc
    ) {
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(HIGHLIGHT_STYLES_CSS);
      doc.adoptedStyleSheets = [...doc.adoptedStyleSheets, sheet];
      adoptedSheetByDoc.set(doc, sheet);
      return 'adopted';
    }
  } catch {
    // Fall back to a Light DOM <style> tag on restricted or older runtimes.
  }

  const existingTag = doc.querySelector<HTMLStyleElement>(
    `style[${HIGHLIGHT_STYLE_ATTR}]`
  );
  if (existingTag) {
    return 'style-tag';
  }

  const styleEl = doc.createElement('style');
  styleEl.setAttribute(HIGHLIGHT_STYLE_ATTR, '1');
  styleEl.textContent = HIGHLIGHT_STYLES_CSS;
  (doc.head ?? doc.documentElement).appendChild(styleEl);
  return 'style-tag';
}

export function removeHighlightStyles(doc: Document = document): void {
  const sheet = adoptedSheetByDoc.get(doc);
  if (sheet && Array.isArray(doc.adoptedStyleSheets)) {
    doc.adoptedStyleSheets = doc.adoptedStyleSheets.filter((s) => s !== sheet);
    adoptedSheetByDoc.delete(doc);
  }

  const styleEl = doc.querySelector<HTMLStyleElement>(
    `style[${HIGHLIGHT_STYLE_ATTR}]`
  );
  styleEl?.remove();
}
