import { afterEach, describe, expect, it, vi } from 'vitest';
import { streamAnthropicMessages } from '../src/ai/providers/anthropic';
import {
  BuiltInNanoSessionManager,
  NANO_LANGUAGE_OPTIONS,
  checkNanoAvailability,
  formatNanoDownloadError,
} from '../src/ai/providers/builtin-nano';
import { streamGeminiGenerate } from '../src/ai/providers/gemini-api';
import { streamOpenAiCompatibleChat } from '../src/ai/providers/openai-compatible';
import { parseSseStream } from '../src/ai/sse-parser';

function makeChunkedByteStream(parts: Uint8Array[]): ReadableStream<Uint8Array> {
  return new ReadableStream({
    start(controller) {
      for (const part of parts) {
        controller.enqueue(part);
      }
      controller.close();
    },
  });
}

function makeTextSseResponse(chunks: string[]): Response {
  const encoder = new TextEncoder();
  return new Response(
    makeChunkedByteStream(chunks.map((c) => encoder.encode(c))),
    {
      status: 200,
      headers: { 'content-type': 'text/event-stream; charset=utf-8' },
    }
  );
}

describe('parseSseStream', () => {
  it('handles multi-byte UTF-8 splits across chunks and stops at [DONE]', async () => {
    const encoder = new TextEncoder();
    const raw = encoder.encode(
      'data: {"t":"端侧推理"}\r\n\r\ndata: {"t":"分页缓存"}\n\ndata: [DONE]\n\ndata: {"t":"should-ignore"}\n\n'
    );
    // Split directly inside UTF-8 multibyte bytes.
    const split1 = raw.slice(0, 14);
    const split2 = raw.slice(14, 29);
    const split3 = raw.slice(29);

    const events: string[] = [];
    await parseSseStream(makeChunkedByteStream([split1, split2, split3]), (ev) => {
      events.push(ev.data);
    });

    expect(events).toEqual(['{"t":"端侧推理"}', '{"t":"分页缓存"}']);
  });
});

describe('BYOK SSE providers', () => {
  it('streams OpenAI-compatible / Ollama responses (omitting Authorization when apiKey empty)', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () =>
      makeTextSseResponse([
        'data: {"choices":[{"delta":{"content":"KV "}}]}\n\n',
        'data: {"choices":[{"delta":{"content":"Cache"}}],"usage":{"prompt_tokens":18,"completion_tokens":7}}\n\n',
        'data: [DONE]\n\n',
      ])
    );

    const deltas: string[] = [];
    const result = await streamOpenAiCompatibleChat({
      baseUrl: 'http://localhost:11434/v1',
      model: 'qwen2.5:7b',
      systemPrompt: 'sys',
      userPrompt: 'usr',
      onChunk: (d) => deltas.push(d),
      fetchImpl: fetchMock,
    });

    const headers = fetchMock.mock.calls[0]?.[1]?.headers as Record<string, string>;
    expect(headers.Authorization).toBeUndefined();
    expect(deltas.join('')).toBe('KV Cache');
    expect(result.fullText).toBe('KV Cache');
    expect(result.usage).toEqual({ inputTokens: 18, outputTokens: 7 });
  });

  it('sends anthropic-dangerous-direct-browser-access header and parses Anthropic SSE deltas & usage', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () =>
      makeTextSseResponse([
        'event: message_start\ndata: {"type":"message_start","message":{"usage":{"input_tokens":31}}}\n\n',
        'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"分页"}}\n\n',
        'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"缓存"}}\n\n',
        'event: message_delta\ndata: {"type":"message_delta","usage":{"output_tokens":12}}\n\n',
      ])
    );

    const deltas: string[] = [];
    const result = await streamAnthropicMessages({
      model: 'claude-haiku-4-5',
      apiKey: 'sk-ant-test-only',
      systemPrompt: 'sys',
      userPrompt: 'usr',
      onChunk: (d) => deltas.push(d),
      fetchImpl: fetchMock,
    });

    const [url, init] = fetchMock.mock.calls[0]!;
    const headers = init?.headers as Record<string, string>;
    expect(url).toBe('https://api.anthropic.com/v1/messages');
    expect(headers['anthropic-dangerous-direct-browser-access']).toBe('true');
    expect(headers['x-api-key']).toBe('sk-ant-test-only');
    expect(headers['anthropic-version']).toBe('2023-06-01');
    expect(deltas.join('')).toBe('分页缓存');
    expect(result.fullText).toBe('分页缓存');
    expect(result.usage).toEqual({ inputTokens: 31, outputTokens: 12 });
  });

  it('sends x-goog-api-key header (never in URL) and parses Gemini SSE stream', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () =>
      makeTextSseResponse([
        'data: {"candidates":[{"content":{"parts":[{"text":"投机"}]}}]}\n\n',
        'data: {"candidates":[{"content":{"parts":[{"text":"解码"}]}}],"usageMetadata":{"promptTokenCount":20,"candidatesTokenCount":9}}\n\n',
      ])
    );

    const deltas: string[] = [];
    const result = await streamGeminiGenerate({
      model: 'gemini-2.5-flash',
      apiKey: 'gem-key-test',
      systemPrompt: 'sys',
      userPrompt: 'usr',
      onChunk: (d) => deltas.push(d),
      fetchImpl: fetchMock,
    });

    const [url, init] = fetchMock.mock.calls[0]!;
    const headers = init?.headers as Record<string, string>;
    expect(String(url)).not.toContain('gem-key-test');
    expect(headers['x-goog-api-key']).toBe('gem-key-test');
    expect(result.fullText).toBe('投机解码');
    expect(result.usage).toEqual({ inputTokens: 20, outputTokens: 9 });
  });
});

describe('BuiltInNanoSessionManager', () => {
  const originalLm = (globalThis as { LanguageModel?: unknown }).LanguageModel;

  afterEach(() => {
    (globalThis as { LanguageModel?: unknown }).LanguageModel = originalLm;
  });

  it('supports gesture download with progress and cumulative promptStreaming deltas', async () => {
    const destroy = vi.fn();
    const create = vi.fn(async (opts?: { monitor?: (m: EventTarget) => void }) => {
      if (opts?.monitor) {
        const monitor = new EventTarget();
        opts.monitor(monitor);
        monitor.dispatchEvent(new ProgressEvent('downloadprogress', { loaded: 50, total: 100 }));
        monitor.dispatchEvent(new ProgressEvent('downloadprogress', { loaded: 100, total: 100 }));
      }
      return {
        prompt: async () => '端侧解释',
        promptStreaming: () =>
          new ReadableStream<string>({
            start(controller) {
              controller.enqueue('端侧');
              controller.enqueue('端侧解释');
              controller.close();
            },
          }),
        destroy,
      };
    });

    (globalThis as { LanguageModel?: unknown }).LanguageModel = {
      availability: async () => 'available',
      create,
    };

    const manager = new BuiltInNanoSessionManager();
    const progress: number[] = [];
    expect(await manager.downloadWithGesture((p) => progress.push(p))).toBe(true);
    expect(progress).toEqual([50, 100, 100]);

    const deltas: string[] = [];
    const res = await manager.promptStream({
      systemPrompt: 'sys',
      userPrompt: 'usr',
      onChunk: (d) => deltas.push(d),
    });
    expect(deltas).toEqual(['端侧', '解释']);
    expect(res.fullText).toBe('端侧解释');

    manager.dispose();
    expect(destroy).toHaveBeenCalled();
  });

  it('uses supported output language en (never zh), retries bare create on NotSupportedError, and formats errors clearly', async () => {
    const availability = vi.fn(async () => 'downloadable' as const);
    const create = vi
      .fn()
      .mockRejectedValueOnce(
        Object.assign(new Error('Unsupported language config'), {
          name: 'NotSupportedError',
        })
      )
      .mockResolvedValueOnce({
        prompt: async () => 'ok',
        destroy: vi.fn(),
      });

    (globalThis as { LanguageModel?: unknown }).LanguageModel = {
      availability,
      create,
    };

    expect(await checkNanoAvailability(1000)).toBe('downloadable');
    expect(availability).toHaveBeenCalledWith(NANO_LANGUAGE_OPTIONS);
    expect(NANO_LANGUAGE_OPTIONS.expectedOutputs[0]?.languages).toEqual(['en']);
    expect(NANO_LANGUAGE_OPTIONS.expectedOutputs[0]?.languages).not.toContain('zh');

    const manager = new BuiltInNanoSessionManager();
    expect(await manager.downloadWithGesture()).toBe(true);
    expect(create).toHaveBeenCalledTimes(2);
    expect(create.mock.calls[0]?.[0]).toMatchObject(NANO_LANGUAGE_OPTIONS);
    expect(create.mock.calls[1]?.[0]).not.toHaveProperty('expectedOutputs');

    expect(
      formatNanoDownloadError(
        Object.assign(new Error('gesture required'), { name: 'NotAllowedError' })
      )
    ).toContain('用户手势');
    expect(
      formatNanoDownloadError(
        Object.assign(new Error('bad lang'), { name: 'NotSupportedError' })
      )
    ).toContain('NotSupportedError: bad lang');
    expect(formatNanoDownloadError(new Error('Disk almost full'))).toContain(
      'Disk almost full'
    );
  });
});
