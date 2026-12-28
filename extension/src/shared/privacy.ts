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
