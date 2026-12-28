import { isIgnoredInternalUrl } from './url-utils';

export const DEFAULT_EXCLUDED_MATCHES = [
  '*://mail.google.com/*',
  '*://outlook.live.com/*',
  '*://*.1password.com/*',
  '*://*.bitwarden.com/*',
  '*://localhost/*',
  '*://127.0.0.1/*',
] as const;

export const DEFAULT_EXCLUDED_HOST_PATTERNS = [
  /^mail\.google\.com$/i,
  /^outlook\.live\.com$/i,
  /(^|\.)1password\.com$/i,
  /(^|\.)bitwarden\.com$/i,
  /^localhost$/i,
  /^127\.0\.0\.1$/,
] as const;

export function isExcludedUrl(rawUrl: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return true;
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return true;
  }

  return DEFAULT_EXCLUDED_HOST_PATTERNS.some((pattern) =>
    pattern.test(parsed.hostname)
  );
}

/**
 * Background trail-recording exclusion check.
 * Allows local file:// PDFs while blocking internal browser schemes,
 * non-http(s) URLs, localhost, and sensitive domains (Gmail/Outlook/password managers).
 */
export function isExcludedTrailUrl(rawUrl: string | undefined): boolean {
  if (!rawUrl || isIgnoredInternalUrl(rawUrl)) {
    return true;
  }
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return true;
  }
  if (
    parsed.protocol === 'file:' &&
    parsed.pathname.toLowerCase().endsWith('.pdf')
  ) {
    return false;
  }
  return isExcludedUrl(rawUrl);
}
