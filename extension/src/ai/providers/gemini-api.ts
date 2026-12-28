import { parseSseStream } from '../sse-parser';
import type { ProviderStreamResult } from './openai-compatible';

export interface GeminiApiRequest {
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

function buildGeminiStreamUrl(baseUrl: string | undefined, model: string): string {
  const base = (
    baseUrl?.trim() || 'https://generativelanguage.googleapis.com'
  ).replace(/\/+$/, '');
  const safeModel = encodeURIComponent(model.trim());
  return `${base}/v1beta/models/${safeModel}:streamGenerateContent?alt=sse`;
}

export async function streamGeminiGenerate(
  params: GeminiApiRequest
): Promise<ProviderStreamResult> {
  const fetchImpl = params.fetchImpl ?? fetch;
  const endpoint = buildGeminiStreamUrl(params.baseUrl, params.model);

  const resp = await fetchImpl(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      // Pass API key via header rather than URL query parameter.
      'x-goog-api-key': params.apiKey.trim(),
    },
    signal: params.signal,
    body: JSON.stringify({
      systemInstruction: {
        parts: [{ text: params.systemPrompt }],
      },
      contents: [
        {
          role: 'user',
          parts: [{ text: params.userPrompt }],
        },
      ],
      generationConfig: {
        maxOutputTokens: params.maxTokens ?? 260,
      },
    }),
  });

  if (!resp.ok) {
    const errText = await resp.text().catch(() => '');
    throw new Error(
      `Gemini API 返回 HTTP ${resp.status}${errText ? `: ${errText.slice(0, 140)}` : ''}`
    );
  }

  const contentType = resp.headers.get('content-type') ?? '';
  if (!resp.body || !contentType.includes('text/event-stream')) {
    const data = (await resp.json()) as {
      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
      usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number };
    };
    const fullText = (data.candidates?.[0]?.content?.parts ?? [])
      .map((p) => p.text ?? '')
      .join('')
      .trim();
    if (fullText) params.onChunk?.(fullText);
    return {
      fullText,
      usage: {
        inputTokens: data.usageMetadata?.promptTokenCount ?? 0,
        outputTokens: data.usageMetadata?.candidatesTokenCount ?? 0,
      },
    };
  }

  let fullText = '';
  const usage = { inputTokens: 0, outputTokens: 0 };

  await parseSseStream(
    resp.body,
    ({ data }) => {
      try {
        const parsed = JSON.parse(data) as {
          candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
          usageMetadata?: {
            promptTokenCount?: number;
            candidatesTokenCount?: number;
          };
        };
        const text = (parsed.candidates?.[0]?.content?.parts ?? [])
          .map((p) => p.text ?? '')
          .join('');
        if (text) {
          fullText += text;
          params.onChunk?.(text);
        }
        if (parsed.usageMetadata) {
          usage.inputTokens =
            parsed.usageMetadata.promptTokenCount ?? usage.inputTokens;
          usage.outputTokens =
            parsed.usageMetadata.candidatesTokenCount ?? usage.outputTokens;
        }
      } catch {
        // Ignore malformed SSE JSON payload.
      }
    },
    params.signal
  );

  return { fullText: fullText.trim(), usage };
}
