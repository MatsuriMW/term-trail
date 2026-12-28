export interface ExtractedPdfResult {
  pageCount: number;
  extractedPages: number;
  fullText: string;
  paragraphs: string[];
  candidateTerms: string[];
}

const PDF_TERM_STOP_WORDS = new Set([
  'the', 'this', 'that', 'these', 'those', 'with', 'from', 'into', 'when',
  'where', 'which', 'while', 'about', 'after', 'before', 'between', 'under',
  'over', 'each', 'many', 'more', 'most', 'some', 'such', 'than', 'then',
  'they', 'their', 'there', 'have', 'been', 'will', 'would', 'could', 'should',
  'also', 'both', 'using', 'used', 'based', 'figure', 'table', 'section',
  'page', 'paper', 'abstract', 'introduction', 'conclusion', 'references',
  'results', 'method', 'methods', 'however', 'therefore', 'because', 'through',
  'during', 'within', 'without', 'other', 'first', 'second', 'third',
]);

export function isPdfUrl(rawUrl: string): boolean {
  if (!rawUrl) return false;
  if (/^data:application\/pdf/i.test(rawUrl)) return true;
  if (/^chrome-extension:\/\/mhjfbmdgcfjbbpaeojofohoefgiehjai\//i.test(rawUrl)) {
    return true;
  }
  try {
    const parsed = new URL(rawUrl);
    const pathname = parsed.pathname.toLowerCase();
    if (pathname.endsWith('.pdf')) return true;
    // arXiv / similar preprint endpoints omit the .pdf suffix.
    if (parsed.hostname.endsWith('arxiv.org') && /^\/pdf\//i.test(parsed.pathname)) {
      return true;
    }
    return false;
  } catch {
    return /\.pdf(?:$|[?#])/i.test(rawUrl);
  }
}

export function isLocalFilePdf(rawUrl: string): boolean {
  return /^file:\/\//i.test(rawUrl) && isPdfUrl(rawUrl);
}

export function decodeBase64ToUint8Array(base64: string): Uint8Array {
  const cleaned = base64.replace(/\s+/g, '');
  const binary = atob(cleaned);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function encodeUint8ArrayToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    parts.push(String.fromCharCode(...slice));
  }
  return btoa(parts.join(''));
}

export function extractTermsFromPlainText(text: string, limit = 16): string[] {
  const seen = new Set<string>();
  const results: string[] = [];
  const push = (raw: string): void => {
    const cleaned = raw.trim();
    if (cleaned.length < 2 || cleaned.length > 36) return;
    const key = cleaned.toLowerCase();
    if (PDF_TERM_STOP_WORDS.has(key) || seen.has(key)) return;
    seen.add(key);
    results.push(cleaned);
  };

  // Multi-word capitalized phrases, acronyms, and camelCase technical terms.
  const phraseRe =
    /\b(?:[A-Z][A-Za-z0-9-]{1,20})(?:\s+(?:[A-Z][A-Za-z0-9-]{1,20})){1,3}\b/g;
  for (const match of text.matchAll(phraseRe)) {
    const words = match[0].split(/\s+/).filter(
      (w) => !PDF_TERM_STOP_WORDS.has(w.toLowerCase())
    );
    if (words.length >= 2) {
      push(words.join(' '));
      if (results.length >= limit) return results;
    }
  }

  const tokenRe = /\b(?:[A-Z]{2,8}|[a-z]+[A-Z][A-Za-z0-9]*|[A-Z][a-z]+[A-Z][A-Za-z0-9]*)\b/g;
  for (const match of text.matchAll(tokenRe)) {
    push(match[0]);
    if (results.length >= limit) return results;
  }

  const cjkRe = /[\u4e00-\u9fff]{3,6}(?:算法|模型|协议|架构|机制|缓存|索引|网络|系统|推理|向量|框架|理论)/g;
  for (const match of text.matchAll(cjkRe)) {
    push(match[0]);
    if (results.length >= limit) return results;
  }

  return results;
}

export async function checkFileSchemeAccess(): Promise<boolean> {
  if (
    typeof chrome === 'undefined' ||
    typeof chrome.extension?.isAllowedFileSchemeAccess !== 'function'
  ) {
    return false;
  }
  return chrome.extension.isAllowedFileSchemeAccess();
}

function defaultWorkerSrc(): string {
  if (
    typeof chrome !== 'undefined' &&
    typeof chrome.runtime?.getURL === 'function'
  ) {
    return chrome.runtime.getURL('pdf.worker.min.mjs');
  }
  return 'pdf.worker.min.mjs';
}

/**
 * Extracts text layer from raw PDF bytes using locally bundled pdf.worker.min.mjs.
 * Must run inside a Window context (Side Panel), never inside Service Worker or Content Script.
 */
export async function extractPdfTextFromBytes(
  bytes: Uint8Array,
  options: { maxPages?: number; workerSrc?: string; pdfjsModule?: typeof import('pdfjs-dist') } = {}
): Promise<ExtractedPdfResult> {
  const maxPages = Math.max(1, options.maxPages ?? 12);
  const pdfjsLib = options.pdfjsModule ?? (await import('pdfjs-dist'));
  pdfjsLib.GlobalWorkerOptions.workerSrc =
    options.workerSrc ?? defaultWorkerSrc();

  const loadingTask = pdfjsLib.getDocument({
    data: bytes,
    isEvalSupported: false,
    useSystemFonts: true,
    disableFontFace: true,
  });

  const pdfDoc = await loadingTask.promise;
  try {
    const pageCount = pdfDoc.numPages;
    const extractedPages = Math.min(pageCount, maxPages);
    const paragraphs: string[] = [];

    for (let pageNo = 1; pageNo <= extractedPages; pageNo++) {
      const page = await pdfDoc.getPage(pageNo);
      const textContent = await page.getTextContent();
      const lines: string[] = [];
      let buffer = '';

      for (const item of textContent.items) {
        if (!('str' in item)) continue;
        const piece = item.str;
        if (piece) {
          buffer += buffer && !buffer.endsWith(' ') && !piece.startsWith(' ')
            ? ` ${piece}`
            : piece;
        }
        if (item.hasEOL) {
          const line = buffer.replace(/\s+/g, ' ').trim();
          if (line) lines.push(line);
          buffer = '';
        }
      }
      const tail = buffer.replace(/\s+/g, ' ').trim();
      if (tail) lines.push(tail);

      const pageText = lines.join(' ').replace(/\s+/g, ' ').trim();
      if (pageText) {
        paragraphs.push(pageText);
      }
      page.cleanup?.();
    }

    const fullText = paragraphs.join('\n\n').trim();
    const candidateTerms = extractTermsFromPlainText(fullText, 16);
    return {
      pageCount,
      extractedPages,
      fullText,
      paragraphs,
      candidateTerms,
    };
  } finally {
    await pdfDoc.destroy();
  }
}
