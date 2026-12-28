import type { LlmProviderKind } from '../shared/models';

const STATIC_ORIGINS = new Set([
  'https://*.wikipedia.org/*',
  'https://developer.mozilla.org/*',
  // Chrome includes content_scripts.matches in permissions.getAll().origins.
  'http://*/*',
  'https://*/*',
]);

export function defaultBaseUrlForProvider(
  provider: LlmProviderKind
): string | undefined {
  switch (provider) {
    case 'openai_compatible':
      return 'https://api.openai.com/v1';
    case 'anthropic':
      return 'https://api.anthropic.com';
    case 'gemini':
      return 'https://generativelanguage.googleapis.com';
    case 'ollama':
      return 'http://localhost:11434/v1';
    case 'builtin_nano':
    case 'wiki_mdn':
      return undefined;
  }
}

export function defaultModelForProvider(provider: LlmProviderKind): string {
  switch (provider) {
    case 'builtin_nano':
      return 'gemini-nano';
    case 'openai_compatible':
      return 'gpt-4o-mini';
    case 'anthropic':
      return 'claude-haiku-4-5';
    case 'gemini':
      return 'gemini-2.5-flash';
    case 'ollama':
      return 'qwen2.5:7b';
    case 'wiki_mdn':
      return 'wiki-mdn';
  }
}

export function originPatternFromBaseUrl(baseUrl: string): string {
  const parsed = new URL(baseUrl.trim());
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('仅支持 http:// 或 https:// 协议的网关地址');
  }
  return `${parsed.origin}/*`;
}

export async function hasOriginPermission(baseUrl: string): Promise<boolean> {
  try {
    const pattern = originPatternFromBaseUrl(baseUrl);
    if (STATIC_ORIGINS.has(pattern)) {
      return true;
    }
    return await chrome.permissions.contains({ origins: [pattern] });
  } catch {
    return false;
  }
}

/**
 * Must be invoked directly inside a user click gesture from Options or Side Panel.
 */
export async function requestOriginPermission(baseUrl: string): Promise<boolean> {
  const pattern = originPatternFromBaseUrl(baseUrl);
  if (await chrome.permissions.contains({ origins: [pattern] })) {
    return true;
  }
  return chrome.permissions.request({ origins: [pattern] });
}

export async function listGrantedOptionalOrigins(): Promise<string[]> {
  const all = await chrome.permissions.getAll();
  return (all.origins ?? []).filter((origin) => !STATIC_ORIGINS.has(origin));
}

export async function revokeOriginPermission(originPattern: string): Promise<boolean> {
  if (STATIC_ORIGINS.has(originPattern)) {
    return false;
  }
  return chrome.permissions.remove({ origins: [originPattern] });
}
