import { parseSseStream } from '../sse-parser';
import type { ProviderStreamResult } from './openai-compatible';

export interface AnthropicRequest {
  baseUrl?: string;
  model: string;
  apiKey: string;
  systemPrompt: string;
  userPrompt: string;
  maxTokens?: number;
  onChunk?: (delta: string) => void;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
}

function buildMessagesUrl(baseUrl: string | undefined): string {
  const base = (baseUrl?.trim() || 'https://api.anthropic.com').replace(/\/+$/, '');
  if (base.endsWith('/v1/messages')) return base;
  if (base.endsWith('/v1')) return `${base}/messages`;
  return `${base}/v1/messages`;
}

export async function streamAnthropicMessages(
  params: AnthropicRequest
): Promise<ProviderStreamResult> {
  const fetchImpl = params.fetchImpl ?? fetch;
  const endpoint = buildMessagesUrl(params.baseUrl);

  const resp = await fetchImpl(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': params.apiKey.trim(),
      'anthropic-version': '2023-06-01',
      // Required by Anthropic for direct browser/extension requests without a proxy.
      'anthropic-dangerous-direct-browser-access': 'true',
    },
    signal: params.signal,
    body: JSON.stringify({
      model: params.model,
      max_tokens: params.maxTokens ?? 260,
      system: params.systemPrompt,
      messages: [{ role: 'user', content: params.userPrompt }],
      stream: true,
    }),
  });

  if (!resp.ok) {
    const errText = await resp.text().catch(() => '');
    throw new Error(
      `Anthropic 接口返回 HTTP ${resp.status}${errText ? `: ${errText.slice(0, 140)}` : ''}`
    );
  }

  const contentType = resp.headers.get('content-type') ?? '';
  if (!resp.body || !contentType.includes('text/event-stream')) {
    const data = (await resp.json()) as {
      content?: Array<{ type?: string; text?: string }>;
      usage?: { input_tokens?: number; output_tokens?: number };
    };
    const fullText = (data.content ?? [])
      .filter((item) => item.type === 'text' && item.text)
      .map((item) => item.text)
      .join('')
      .trim();
    if (fullText) params.onChunk?.(fullText);
    return {
      fullText,
      usage: {
        inputTokens: data.usage?.input_tokens ?? 0,
        outputTokens: data.usage?.output_tokens ?? 0,
      },
    };
  }

  let fullText = '';
  const usage = { inputTokens: 0, outputTokens: 0 };

  await parseSseStream(
    resp.body,
    ({ event, data }) => {
      try {
        const parsed = JSON.parse(data) as {
          type?: string;
          delta?: { type?: string; text?: string };
          message?: { usage?: { input_tokens?: number } };
          usage?: { input_tokens?: number; output_tokens?: number };
        };
        const eventType = event ?? parsed.type;
        if (eventType === 'message_start' && parsed.message?.usage?.input_tokens !== undefined) {
          usage.inputTokens = parsed.message.usage.input_tokens;
        } else if (eventType === 'content_block_delta' && parsed.delta?.text) {
          fullText += parsed.delta.text;
          params.onChunk?.(parsed.delta.text);
        } else if (eventType === 'message_delta' && parsed.usage?.output_tokens !== undefined) {
          usage.outputTokens = parsed.usage.output_tokens;
        }
      } catch {
        // Ignore malformed SSE JSON payload.
      }
    },
    params.signal
  );

  return { fullText: fullText.trim(), usage };
}
