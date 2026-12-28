import type { AiAvailability } from '../../shared/models';

export interface NanoPromptResult {
  fullText: string;
  usage?: { inputTokens: number; outputTokens: number };
}

interface LanguageModelGlobalLike {
  availability?: (options?: Record<string, unknown>) => Promise<AiAvailability>;
  create?: (options?: {
    initialPrompts?: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>;
    expectedOutputs?: Array<{ type: 'text'; languages?: string[] }>;
    signal?: AbortSignal;
    monitor?: (monitor: {
      addEventListener: (
        type: 'downloadprogress',
        listener: (ev: ProgressEvent) => void
      ) => void;
    }) => void;
  }) => Promise<LanguageModelSessionLike>;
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
  try {
    const result = await Promise.race<AiAvailability>([
      api.availability(),
      new Promise<AiAvailability>((resolve) =>
        setTimeout(() => resolve('unavailable'), timeoutMs)
      ),
    ]);
    if (
      result === 'available' ||
      result === 'downloadable' ||
      result === 'downloading' ||
      result === 'unavailable'
    ) {
      return result;
    }
    return 'unavailable';
  } catch {
    return 'unavailable';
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
    const created = await api.create({
      expectedOutputs: [{ type: 'text', languages: ['zh', 'en'] }],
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
      this.session = await api.create({
        initialPrompts: [{ role: 'system', content: params.systemPrompt }],
        expectedOutputs: [{ type: 'text', languages: ['zh', 'en'] }],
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
    session = await api.create({
      initialPrompts: [{ role: 'system', content: params.systemPrompt }],
      expectedOutputs: [{ type: 'text', languages: ['zh', 'en'] }],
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

interface SummarizerGlobalLike {
  availability?: (options?: Record<string, unknown>) => Promise<AiAvailability>;
  create?: (options?: {
    type?: 'key-points' | 'tldr' | 'teaser' | 'headline';
    format?: 'markdown' | 'plain-text';
    length?: 'short' | 'medium' | 'long';
    sharedContext?: string;
    signal?: AbortSignal;
  }) => Promise<SummarizerSessionLike>;
}

interface SummarizerSessionLike {
  summarize(input: string, options?: { context?: string; signal?: AbortSignal }): Promise<string>;
  destroy?: () => void;
}

function getSummarizerGlobal(): SummarizerGlobalLike | undefined {
  return (globalThis as { Summarizer?: SummarizerGlobalLike }).Summarizer;
}

/**
 * Read-only availability check with timeout so headless environments never stall UI.
 */
export async function checkSummarizerAvailability(
  timeoutMs = 2500
): Promise<AiAvailability> {
  const api = getSummarizerGlobal();
  if (!api || typeof api.availability !== 'function') {
    return 'unavailable';
  }
  try {
    const result = await Promise.race<AiAvailability>([
      api.availability(),
      new Promise<AiAvailability>((resolve) =>
        setTimeout(() => resolve('unavailable'), timeoutMs)
      ),
    ]);
    if (
      result === 'available' ||
      result === 'downloadable' ||
      result === 'downloading' ||
      result === 'unavailable'
    ) {
      return result;
    }
    return 'unavailable';
  } catch {
    return 'unavailable';
  }
}

/**
 * Holds a Chrome Summarizer API session inside the Side Panel Window context.
 */
export class BuiltInSummarizerManager {
  private session: SummarizerSessionLike | null = null;

  async availability(timeoutMs = 2500): Promise<AiAvailability> {
    return checkSummarizerAvailability(timeoutMs);
  }

  async summarizeKeyPoints(
    text: string,
    context?: string,
    signal?: AbortSignal
  ): Promise<string> {
    const api = getSummarizerGlobal();
    if (!api || typeof api.create !== 'function') {
      throw new Error('Summarizer API unavailable');
    }

    const state = await this.availability();
    if (state !== 'available') {
      throw new Error(`Summarizer not ready: ${state}`);
    }

    if (!this.session) {
      this.session = await api.create({
        type: 'key-points',
        format: 'markdown',
        length: 'medium',
        sharedContext: '中文研究浏览思维链总结，关注因果脉络与未解问题。',
        signal,
      });
    }

    const output = await this.session.summarize(text, { context, signal });
    return output.trim();
  }

  dispose(): void {
    try {
      this.session?.destroy?.();
    } catch {
      // Ignore cleanup errors.
    }
    this.session = null;
  }
}
