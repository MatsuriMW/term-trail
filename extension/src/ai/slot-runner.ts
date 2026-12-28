import type { TermTrailDb } from '../shared/db';
import type { AiSettings, ModelSlotConfig } from '../shared/models';
import { defaultBaseUrlForProvider } from './origin-permissions';
import { streamAnthropicMessages } from './providers/anthropic';
import type { NanoPromptResult } from './providers/builtin-nano';
import { streamGeminiGenerate } from './providers/gemini-api';
import {
  streamOpenAiCompatibleChat,
  type ProviderStreamResult,
} from './providers/openai-compatible';

export interface RouterDeps {
  db?: TermTrailDb;
  settings?: AiSettings;
  fetchImpl?: typeof fetch;
  hasPermission?: (baseUrl: string) => Promise<boolean>;
  invokeWindowNano?: (params: {
    systemPrompt: string;
    userPrompt: string;
    responseConstraint?: Record<string, unknown>;
    onChunk?: (delta: string) => void;
    signal?: AbortSignal;
  }) => Promise<NanoPromptResult | null>;
  invokeWindowSummarizer?: (params: {
    text: string;
    context?: string;
    signal?: AbortSignal;
  }) => Promise<string | null>;
  now?: () => number;
}

export function currentMonthKey(timestamp: number): string {
  const d = new Date(timestamp);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

export function isByokProvider(provider: ModelSlotConfig['provider']): boolean {
  return (
    provider === 'openai_compatible' ||
    provider === 'anthropic' ||
    provider === 'gemini' ||
    provider === 'ollama'
  );
}

export function throwIfAborted(signal?: AbortSignal): void {
  if (!signal?.aborted) return;
  throw signal.reason ?? new DOMException('Aborted', 'AbortError');
}

function resolveEffectiveBaseUrl(slot: ModelSlotConfig): string | undefined {
  return slot.baseUrl?.trim() || defaultBaseUrlForProvider(slot.provider);
}

export async function runByokSlot(
  slot: ModelSlotConfig,
  prompt: { systemPrompt: string; userPrompt: string },
  options: {
    maxTokens?: number;
    onChunk?: (delta: string) => void;
    signal?: AbortSignal;
    fetchImpl?: typeof fetch;
    hasPermission: (baseUrl: string) => Promise<boolean>;
  }
): Promise<ProviderStreamResult> {
  const baseUrl = resolveEffectiveBaseUrl(slot);
  if (!baseUrl) {
    throw new Error(`Provider ${slot.provider} 缺少 Base URL`);
  }

  const permitted = await options.hasPermission(baseUrl);
  if (!permitted) {
    throw new Error(`尚未授权域名 ${new URL(baseUrl).origin}`);
  }

  if (slot.provider !== 'ollama' && !slot.apiKey?.trim()) {
    throw new Error(`Provider ${slot.provider} 未配置 API Key`);
  }

  if (slot.provider === 'anthropic') {
    return streamAnthropicMessages({
      baseUrl,
      model: slot.model,
      apiKey: slot.apiKey!.trim(),
      systemPrompt: prompt.systemPrompt,
      userPrompt: prompt.userPrompt,
      maxTokens: options.maxTokens ?? slot.maxTokens ?? 260,
      onChunk: options.onChunk,
      signal: options.signal,
      fetchImpl: options.fetchImpl,
    });
  }

  if (slot.provider === 'gemini') {
    return streamGeminiGenerate({
      baseUrl,
      model: slot.model,
      apiKey: slot.apiKey!.trim(),
      systemPrompt: prompt.systemPrompt,
      userPrompt: prompt.userPrompt,
      maxTokens: options.maxTokens ?? slot.maxTokens ?? 260,
      onChunk: options.onChunk,
      signal: options.signal,
      fetchImpl: options.fetchImpl,
    });
  }

  // openai_compatible & ollama share the OpenAI chat/completions wire format.
  return streamOpenAiCompatibleChat({
    baseUrl,
    model: slot.model,
    apiKey: slot.apiKey,
    systemPrompt: prompt.systemPrompt,
    userPrompt: prompt.userPrompt,
    maxTokens: options.maxTokens ?? slot.maxTokens ?? 260,
    onChunk: options.onChunk,
    signal: options.signal,
    fetchImpl: options.fetchImpl,
  });
}
