import { describe, expect, it } from 'vitest';
import { DEFAULT_SEARCH_SUFFIX } from '../src/shared/constants';
import {
  applySearchQuerySuffix,
  normalizeSearchSuffix,
  shouldOpenSelectionCard,
} from '../src/shared/interaction-prefs';

describe('interaction-prefs', () => {
  it('normalizes search suffix while preserving explicit empty string', () => {
    expect(normalizeSearchSuffix(undefined)).toBe(DEFAULT_SEARCH_SUFFIX);
    expect(normalizeSearchSuffix(null)).toBe(DEFAULT_SEARCH_SUFFIX);
    expect(normalizeSearchSuffix('')).toBe('');
    expect(normalizeSearchSuffix('   ')).toBe('');
    expect(normalizeSearchSuffix('  什么意思  ')).toBe('什么意思');
    expect(normalizeSearchSuffix('是什么')).toBe('是什么');
  });

  it('appends search suffix cleanly and deduplicates repeated or punctuated endings', () => {
    expect(applySearchQuerySuffix('PagedAttention')).toBe('PagedAttention 什么意思');
    expect(applySearchQuerySuffix('RAG retrieval augmented generation LLM')).toBe(
      'RAG retrieval augmented generation LLM 什么意思'
    );
    expect(applySearchQuerySuffix('基差交易')).toBe('基差交易 什么意思');
    expect(applySearchQuerySuffix('PagedAttention', '')).toBe('PagedAttention');
    expect(applySearchQuerySuffix('PagedAttention', '   ')).toBe('PagedAttention');
    expect(applySearchQuerySuffix('   ', '什么意思')).toBe('');

    // Deduplication cases
    expect(applySearchQuerySuffix('PagedAttention 什么意思', '什么意思')).toBe(
      'PagedAttention 什么意思'
    );
    expect(applySearchQuerySuffix('PagedAttention什么意思', '什么意思')).toBe(
      'PagedAttention什么意思'
    );
    expect(applySearchQuerySuffix('PagedAttention 什么意思？', '什么意思')).toBe(
      'PagedAttention 什么意思？'
    );
    expect(applySearchQuerySuffix('PagedAttention WHAT?', 'what')).toBe(
      'PagedAttention WHAT?'
    );
    expect(applySearchQuerySuffix('什么意思', '什么意思')).toBe('什么意思');
  });

  it('gates selection popup on toggle or Alt key and enforces 2–24 char length bounds', () => {
    expect(
      shouldOpenSelectionCard({
        selectionPopupEnabled: false,
        altKey: false,
        selectedText: 'PagedAttention',
      })
    ).toBe(false);
    expect(
      shouldOpenSelectionCard({
        selectionPopupEnabled: false,
        altKey: true,
        selectedText: 'PagedAttention',
      })
    ).toBe(true);
    expect(
      shouldOpenSelectionCard({
        selectionPopupEnabled: true,
        altKey: false,
        selectedText: 'PagedAttention',
      })
    ).toBe(true);

    // Length bounds after trimming
    expect(
      shouldOpenSelectionCard({
        selectionPopupEnabled: true,
        altKey: false,
        selectedText: ' a ',
      })
    ).toBe(false);
    expect(
      shouldOpenSelectionCard({
        selectionPopupEnabled: true,
        altKey: false,
        selectedText: ' ab ',
      })
    ).toBe(true);
    expect(
      shouldOpenSelectionCard({
        selectionPopupEnabled: true,
        altKey: false,
        selectedText: 'x'.repeat(24),
      })
    ).toBe(true);
    expect(
      shouldOpenSelectionCard({
        selectionPopupEnabled: true,
        altKey: false,
        selectedText: 'x'.repeat(25),
      })
    ).toBe(false);
    expect(
      shouldOpenSelectionCard({
        selectionPopupEnabled: false,
        altKey: true,
        selectedText: 'x',
      })
    ).toBe(false);
  });
});
