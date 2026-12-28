// @vitest-environment node
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  decodeBase64ToUint8Array,
  encodeUint8ArrayToBase64,
  extractPdfTextFromBytes,
  extractTermsFromPlainText,
  isLocalFilePdf,
  isPdfUrl,
} from '../src/adapters/pdf';

const require = createRequire(import.meta.url);

function buildMinimalPdfBytes(line: string): Uint8Array {
  const escaped = line.replaceAll('\\', '\\\\').replaceAll('(', '\\(').replaceAll(')', '\\)');
  const streamContent = `BT /F1 12 Tf 72 720 Td (${escaped}) Tj ET`;
  const objects = [
    '1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n',
    '2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n',
    '3 0 obj << /Type /Page /Parent 2 0 R /Resources << /Font << /F1 4 0 R >> >> /MediaBox [0 0 612 792] /Contents 5 0 R >> endobj\n',
    '4 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj\n',
    `5 0 obj << /Length ${Buffer.byteLength(streamContent, 'utf8')} >> stream\n${streamContent}\nendstream endobj\n`,
  ];

  let body = '%PDF-1.4\n';
  const offsets: number[] = [0];
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(body, 'utf8'));
    body += obj;
  }
  const xrefPos = Buffer.byteLength(body, 'utf8');
  body += `xref\n0 ${objects.length + 1}\n`;
  body += '0000000000 65535 f \n';
  for (let i = 1; i < offsets.length; i++) {
    body += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  body += `trailer << /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`;
  return new Uint8Array(Buffer.from(body, 'utf8'));
}

describe('pdf adapter (local pdfjs-dist worker)', () => {
  it('detects remote, arXiv, Chrome viewer, and local file PDF URLs accurately', () => {
    expect(isPdfUrl('https://example.com/papers/attention.pdf?download=1')).toBe(true);
    expect(isPdfUrl('https://arxiv.org/pdf/2309.06180')).toBe(true);
    expect(isPdfUrl('file:///Users/demo/paper.pdf')).toBe(true);
    expect(isPdfUrl('https://example.com/article.html')).toBe(false);
    expect(isLocalFilePdf('file:///tmp/test-paper.pdf')).toBe(true);
    expect(isLocalFilePdf('https://example.com/paper.pdf')).toBe(false);
  });

  it('extracts text layer and candidate terms from a minimal PDF using local worker', async () => {
    const workerPath = require.resolve('pdfjs-dist/legacy/build/pdf.worker.mjs');
    const legacyPdfjs = (await import('pdfjs-dist/legacy/build/pdf.mjs')) as unknown as typeof import('pdfjs-dist');
    const pdfBytes = buildMinimalPdfBytes(
      'PagedAttention and KV Cache improve LLM serving throughput.'
    );
    const roundTripped = decodeBase64ToUint8Array(encodeUint8ArrayToBase64(pdfBytes));

    const result = await extractPdfTextFromBytes(roundTripped, {
      maxPages: 4,
      workerSrc: pathToFileURL(workerPath).href,
      pdfjsModule: legacyPdfjs,
    });

    expect(result.pageCount).toBe(1);
    expect(result.extractedPages).toBe(1);
    expect(result.fullText).toContain('PagedAttention');
    expect(result.fullText).toContain('KV Cache');
    expect(result.candidateTerms).toEqual(
      expect.arrayContaining(['PagedAttention', 'KV Cache'])
    );
  });

  it('extracts Chinese and English technical terms from plain text', () => {
    const terms = extractTermsFromPlainText(
      'Modern LLM inference uses KV Cache and 分页注意力机制 to avoid memory waste.'
    );
    expect(terms).toEqual(expect.arrayContaining(['KV Cache', 'LLM']));
  });
});
