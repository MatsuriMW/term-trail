import type { AiAvailability } from '../../shared/models';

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
