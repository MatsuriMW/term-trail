import type { AiAvailability } from '../../shared/models';

export interface NanoPromptResult {
  fullText: string;
  usage?: { inputTokens: number; outputTokens: number };
}

/**
 * Chrome Prompt API currently validates expectedOutputs languages against an allowlist
 * (e.g. en/es/ja) and throws NotSupportedError if 'zh' is passed. Keep 'en' here so
 * availability() and create() agree; prompts still request concise Chinese output.
 */
export const NANO_LANGUAGE_OPTIONS = {
  expectedOutputs: [{ type: 'text' as const, languages: ['en'] }],
};

interface LanguageModelCreateOptions {
  initialPrompts?: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>;
  expectedOutputs?: Array<{ type: 'text'; languages?: string[] }>;
  signal?: AbortSignal;
  monitor?: (monitor: {
    addEventListener: (
      type: 'downloadprogress',
      listener: (ev: ProgressEvent) => void
    ) => void;
  }) => void;
}

interface LanguageModelGlobalLike {
  availability?: (options?: Record<string, unknown>) => Promise<AiAvailability>;
  create?: (options?: LanguageModelCreateOptions) => Promise<LanguageModelSessionLike>;
}

interface LanguageModelSessionLike {
  prompt(
    input: string,
    options?: { responseConstraint?: Record<string, unknown>; signal?: AbortSignal }
  ): Promise<string>;
  promptStreaming?(
    input: string,
    options?: { responseConstraint?: Record<string, unknown>; signal?: AbortSignal }
  ): ReadableStream<string>;
  destroy?: () => void;
}

function getLanguageModelGlobal(): LanguageModelGlobalLike | undefined {
  return (globalThis as { LanguageModel?: LanguageModelGlobalLike }).LanguageModel;
}

function isNotSupportedError(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    (err as { name?: unknown }).name === 'NotSupportedError'
  );
}

async function createSessionWithLanguageFallback(
  api: LanguageModelGlobalLike,
  options: LanguageModelCreateOptions
): Promise<LanguageModelSessionLike> {
  if (typeof api.create !== 'function') {
    throw new Error('LanguageModel API unavailable');
  }
  try {
    return await api.create({ ...options, ...NANO_LANGUAGE_OPTIONS });
  } catch (err) {
    if (!isNotSupportedError(err)) {
      throw err;
    }
    const { expectedOutputs: _ignored, ...bareOptions } = options;
    return api.create(bareOptions);
  }
}

export function formatNanoDownloadError(err: unknown): string {
  const errObj =
    typeof err === 'object' && err !== null
      ? (err as { name?: unknown; message?: unknown })
      : null;
  const name = typeof errObj?.name === 'string' ? errObj.name : '';
  const message =
    typeof errObj?.message === 'string'
      ? errObj.message.trim()
      : err instanceof Error
        ? err.message.trim()
        : String(err).trim();
  const detail = [name, message].filter(Boolean).join(': ') || '未知错误';

  if (name === 'NotAllowedError') {
    return '需要直接点击按钮触发模型下载（缺少用户手势）';
  }
  if (name === 'NotSupportedError') {
    return `当前 Chrome 暂不支持该端侧模型配置（${detail}），可改用 BYOK 或 Wiki/MDN`;
  }
  return `下载失败：${detail}（可在 chrome://on-device-internals 检查状态与 22GB 磁盘空间）`;
}

/**
 * Read-only availability check with timeout so headless environments never stall UI.
 * Never triggers model download.
 */
export async function checkNanoAvailability(
  timeoutMs = 2500
): Promise<AiAvailability> {
  const api = getLanguageModelGlobal();
  if (!api || typeof api.availability !== 'function') {
    return 'unavailable';
  }

  const normalize = (value: unknown): AiAvailability =>
    value === 'available' ||
    value === 'downloadable' ||
    value === 'downloading' ||
    value === 'unavailable'
      ? value
      : 'unavailable';

  const runWithTimeout = (opts?: Record<string, unknown>) =>
    Promise.race<AiAvailability>([
      api.availability!(opts).then(normalize),
      new Promise<AiAvailability>((resolve) =>
        setTimeout(() => resolve('unavailable'), timeoutMs)
      ),
    ]);

  try {
    return await runWithTimeout(NANO_LANGUAGE_OPTIONS);
  } catch {
    try {
      return await runWithTimeout();
    } catch {
      return 'unavailable';
    }
  }
}

async function consumePromptStream(
  session: LanguageModelSessionLike,
  userPrompt: string,
  options: {
    responseConstraint?: Record<string, unknown>;
    onChunk?: (delta: string) => void;
    signal?: AbortSignal;
  }
): Promise<string> {
  if (typeof session.promptStreaming === 'function') {
    const stream = session.promptStreaming(userPrompt, {
      responseConstraint: options.responseConstraint,
      signal: options.signal,
    });
    const reader = stream.getReader();
    let fullText = '';
    try {
      while (true) {
        if (options.signal?.aborted) {
          await reader.cancel().catch(() => {});
          break;
        }
        const { value, done } = await reader.read();
        if (done) break;
        if (!value) continue;
        // Chrome Prompt API may yield cumulative strings or incremental deltas depending on version.
        if (fullText && value.startsWith(fullText)) {
          const delta = value.slice(fullText.length);
          fullText = value;
          if (delta) options.onChunk?.(delta);
        } else {
          fullText += value;
          options.onChunk?.(value);
        }
      }
      return fullText.trim();
    } finally {
      reader.releaseLock();
    }
  }

  const text = (
    await session.prompt(userPrompt, {
      responseConstraint: options.responseConstraint,
      signal: options.signal,
    })
  ).trim();
  if (text) options.onChunk?.(text);
  return text;
}

/**
 * Holds a warm Built-in AI session inside a long-lived Window context
 * (Side Panel or Options page) so MV3 Service Worker idle shutdown does not
 * evict the model session and first downloads run under a legal user gesture.
 */
export class BuiltInNanoSessionManager {
  private session: LanguageModelSessionLike | null = null;
  private currentSystemPrompt = '';

  async availability(timeoutMs = 2500): Promise<AiAvailability> {
    return checkNanoAvailability(timeoutMs);
  }

  async downloadWithGesture(
    onProgress?: (percent: number) => void
  ): Promise<boolean> {
    const api = getLanguageModelGlobal();
    if (!api || typeof api.create !== 'function') {
      return false;
    }
    this.dispose();
    const created = await createSessionWithLanguageFallback(api, {
      monitor(monitor) {
        monitor.addEventListener('downloadprogress', (ev) => {
          const loaded = typeof ev.loaded === 'number' ? ev.loaded : 0;
          const total = typeof ev.total === 'number' ? ev.total : 0;
          const ratio = total > 0 ? loaded / total : loaded;
          onProgress?.(Math.min(100, Math.max(0, Math.round(ratio * 100))));
        });
      },
    });
    this.session = created;
    this.currentSystemPrompt = '';
    onProgress?.(100);
    return true;
  }

  async promptStream(params: {
    systemPrompt: string;
    userPrompt: string;
    responseConstraint?: Record<string, unknown>;
    onChunk?: (delta: string) => void;
    signal?: AbortSignal;
  }): Promise<NanoPromptResult> {
    const api = getLanguageModelGlobal();
    if (!api || typeof api.create !== 'function') {
      throw new Error('LanguageModel API unavailable');
    }

    const state = await this.availability();
    if (state !== 'available') {
      throw new Error(`Gemini Nano not ready: ${state}`);
    }

    if (!this.session || this.currentSystemPrompt !== params.systemPrompt) {
      this.dispose();
      this.session = await createSessionWithLanguageFallback(api, {
        initialPrompts: [{ role: 'system', content: params.systemPrompt }],
        signal: params.signal,
      });
      this.currentSystemPrompt = params.systemPrompt;
    }

    const fullText = await consumePromptStream(this.session, params.userPrompt, {
      responseConstraint: params.responseConstraint,
      onChunk: params.onChunk,
      signal: params.signal,
    });
    return { fullText };
  }

  dispose(): void {
    try {
      this.session?.destroy?.();
    } catch {
      // Ignore destroy errors on expired sessions.
    }
    this.session = null;
    this.currentSystemPrompt = '';
  }
}

/**
 * Direct fallback only when availability() is already "available".
 * Never triggers create() when "downloadable" to avoid NotAllowedError in SW.
 */
export async function tryDirectNanoPrompt(params: {
  systemPrompt: string;
  userPrompt: string;
  responseConstraint?: Record<string, unknown>;
  onChunk?: (delta: string) => void;
  signal?: AbortSignal;
}): Promise<NanoPromptResult | null> {
  const api = getLanguageModelGlobal();
  if (!api || typeof api.create !== 'function') {
    return null;
  }
  const state = await checkNanoAvailability(1500);
  if (state !== 'available') {
    return null;
  }

  let session: LanguageModelSessionLike | null = null;
  try {
    session = await createSessionWithLanguageFallback(api, {
      initialPrompts: [{ role: 'system', content: params.systemPrompt }],
      signal: params.signal,
    });
    const fullText = await consumePromptStream(session, params.userPrompt, {
      responseConstraint: params.responseConstraint,
      onChunk: params.onChunk,
      signal: params.signal,
    });
    return fullText ? { fullText } : null;
  } catch {
    return null;
  } finally {
    try {
      session?.destroy?.();
    } catch {
      // Ignore cleanup errors.
    }
  }
}
