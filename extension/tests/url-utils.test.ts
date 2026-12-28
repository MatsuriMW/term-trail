import { describe, expect, it } from 'vitest';
import {
  deriveTrailTitle,
  detectSearchHub,
  formatDwellMs,
  isIgnoredInternalUrl,
  normalizeUrl,
  pickNextGroupColor,
} from '../src/shared/url-utils';

describe('url-utils', () => {
  it('normalizes URLs by stripping tracking params, hash, default ports, trailing slashes, and sorting params', () => {
    expect(
      normalizeUrl(
        'HTTPS://Example.COM:443/docs/article/?b=2&utm_source=twitter&ref=abc&fbclid=xyz&a=1#section'
      )
    ).toBe('https://example.com/docs/article?a=1&b=2');

    expect(normalizeUrl('http://example.com:80/')).toBe('http://example.com');
  });

  it('flags internal placeholder URLs so no ghost nodes are created', () => {
    expect(isIgnoredInternalUrl('about:blank')).toBe(true);
    expect(isIgnoredInternalUrl('chrome://newtab')).toBe(true);
    expect(isIgnoredInternalUrl('chrome-extension://abc/sidepanel.html')).toBe(true);
    expect(isIgnoredInternalUrl('')).toBe(true);
    expect(isIgnoredInternalUrl(undefined)).toBe(true);
    expect(isIgnoredInternalUrl('https://developer.mozilla.org/en-US/')).toBe(false);
  });

  it('detects common search hub URLs and extracts query text', () => {
    expect(detectSearchHub('https://www.google.com/search?q=PagedAttention')).toEqual({
      isSearchHub: true,
      query: 'PagedAttention',
    });
    expect(detectSearchHub('https://www.bing.com/search?q=KV+Cache')).toEqual({
      isSearchHub: true,
      query: 'KV Cache',
    });
    expect(detectSearchHub('https://kagi.com/search?q=Defuddle')).toEqual({
      isSearchHub: true,
      query: 'Defuddle',
    });
    expect(detectSearchHub('https://duckduckgo.com/?q=Highlight+API')).toEqual({
      isSearchHub: true,
      query: 'Highlight API',
    });
    expect(detectSearchHub('https://www.perplexity.ai/search/web-gpu-123')).toEqual({
      isSearchHub: true,
      query: 'web gpu 123',
    });
    expect(detectSearchHub('https://www.baidu.com/s?wd=%E9%87%8F%E5%8C%96')).toEqual({
      isSearchHub: true,
      query: '量化',
    });
    expect(detectSearchHub('https://developer.mozilla.org/en-US/search?q=Highlight')).toEqual({
      isSearchHub: true,
      query: 'Highlight',
    });
    expect(detectSearchHub('https://example.com/blog/post')).toEqual({
      isSearchHub: false,
    });
  });

  it('rotates group colors avoiding overused hues', () => {
    expect(pickNextGroupColor([])).toBe('blue');
    expect(pickNextGroupColor(['blue'])).toBe('cyan');
    expect(pickNextGroupColor(['blue', 'cyan', 'green'])).toBe('purple');
  });

  it('formats dwell duration and derives compact trail titles', () => {
    expect(formatDwellMs(500)).toBe('<1s');
    expect(formatDwellMs(4200)).toBe('4s');
    expect(formatDwellMs(72_000)).toBe('1m 12s');
    expect(formatDwellMs(120_000)).toBe('2m');

    expect(deriveTrailTitle('PagedAttention - Wikipedia')).toBe('PagedAttention');
    expect(deriveTrailTitle('Very Long Title That Exceeds Eighteen Characters')).toHaveLength(18);
  });
});
