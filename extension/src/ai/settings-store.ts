import type {
  AiSettings,
  LlmProviderKind,
  ModelSlotConfig,
  PublicAiPreferences,
} from '../shared/models';

/**
 * BYOK settings (including apiKey) live exclusively in chrome.storage.local.
 * Never import this module from Content Scripts or copy apiKey into localStorage.
 */
export const AI_SETTINGS_STORAGE_KEY = 'termTrailAiSettings';

export const DEFAULT_AI_SETTINGS: AiSettings = {
  fastSlot: {
    provider: 'builtin_nano',
    model: 'gemini-nano',
  },
  deepSlot: {
    provider: 'builtin_nano',
    model: 'gemini-nano',
  },
  explanationDepth: 'plain',
  showPromptPreview: false,
};

const VALID_PROVIDERS = new Set<LlmProviderKind>([
  'builtin_nano',
  'openai_compatible',
  'anthropic',
  'gemini',
  'ollama',
  'wiki_mdn',
]);

function normalizeSlot(raw: unknown, fallback: ModelSlotConfig): ModelSlotConfig {
  if (!raw || typeof raw !== 'object') {
    return { ...fallback };
  }
  const c = raw as Partial<ModelSlotConfig>;
  const provider =
    c.provider && VALID_PROVIDERS.has(c.provider)
      ? c.provider
      : fallback.provider;
  return {
    provider,
    baseUrl: typeof c.baseUrl === 'string' && c.baseUrl.trim() ? c.baseUrl.trim() : undefined,
    model: typeof c.model === 'string' && c.model.trim() ? c.model.trim() : fallback.model,
    apiKey: typeof c.apiKey === 'string' && c.apiKey.trim() ? c.apiKey.trim() : undefined,
    maxTokens: typeof c.maxTokens === 'number' && Number.isFinite(c.maxTokens) ? c.maxTokens : undefined,
  };
}

export function normalizeAiSettings(raw: unknown): AiSettings {
  if (!raw || typeof raw !== 'object') {
    return {
      fastSlot: { ...DEFAULT_AI_SETTINGS.fastSlot },
      deepSlot: { ...DEFAULT_AI_SETTINGS.deepSlot },
      explanationDepth: DEFAULT_AI_SETTINGS.explanationDepth,
      showPromptPreview: DEFAULT_AI_SETTINGS.showPromptPreview,
    };
  }
  const c = raw as Partial<AiSettings>;
  return {
    fastSlot: normalizeSlot(c.fastSlot, DEFAULT_AI_SETTINGS.fastSlot),
    deepSlot: normalizeSlot(c.deepSlot, DEFAULT_AI_SETTINGS.deepSlot),
    explanationDepth: c.explanationDepth === 'technical' ? 'technical' : 'plain',
    showPromptPreview: Boolean(c.showPromptPreview),
  };
}

export async function readAiSettings(): Promise<AiSettings> {
  const result = await chrome.storage.local.get(AI_SETTINGS_STORAGE_KEY);
  return normalizeAiSettings(result[AI_SETTINGS_STORAGE_KEY]);
}

export async function saveAiSettings(settings: AiSettings): Promise<AiSettings> {
  const normalized = normalizeAiSettings(settings);
  await chrome.storage.local.set({ [AI_SETTINGS_STORAGE_KEY]: normalized });
  return normalized;
}

export function toPublicAiPreferences(settings: AiSettings): PublicAiPreferences {
  return {
    explanationDepth: settings.explanationDepth,
    showPromptPreview: settings.showPromptPreview,
    fastProvider: settings.fastSlot.provider,
    deepProvider: settings.deepSlot.provider,
  };
}
