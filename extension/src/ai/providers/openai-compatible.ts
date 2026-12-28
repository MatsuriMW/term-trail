import { parseSseStream } from '../sse-parser';

export interface ProviderStreamResult {
  fullText: string;
  usage: { inputTokens: number; outputTokens: number };
}

export interface OpenAiCompatRequest {
  baseUrl?: string;
  model: string;
  apiKey?: string;
  systemPrompt: string;
  userPrompt: string;
  maxTokens?: number;
  onChunk?: (delta: string) => void;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
}

function buildCompletionsUrl(baseUrl: string | undefined): string {
  const base = (baseUrl?.trim() || 'https://api.openai.com/v1').replace(/\/+$/, '');
  if (base.endsWith('/chat/completions')) return base;
  return `${base}/chat/completions`;
}

export async function streamOpenAiCompatibleChat(
  params: OpenAiCompatRequest
): Promise<ProviderStreamResult> {
  const fetchImpl = params.fetchImpl ?? fetch;
  const endpoint = buildCompletionsUrl(params.baseUrl);
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (params.apiKey?.trim()) {
    headers.Authorization = `Bearer ${params.apiKey.trim()}`;
  }

  const resp = await fetchImpl(endpoint, {
    method: 'POST',
    headers,
    signal: params.signal,
    body: JSON.stringify({
      model: params.model,
      messages: [
        { role: 'system', content: params.systemPrompt },
        { role: 'user', content: params.userPrompt },
      ],
      max_tokens: params.maxTokens ?? 260,
      stream: true,
      stream_options: { include_usage: true },
    }),
  });

  if (!resp.ok) {
    const errText = await resp.text().catch(() => '');
    throw new Error(
      `OpenAI 兼容接口返回 HTTP ${resp.status}${errText ? `: ${errText.slice(0, 140)}` : ''}`
    );
  }

  const contentType = resp.headers.get('content-type') ?? '';
  if (!resp.body || !contentType.includes('text/event-stream')) {
    const data = (await resp.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
      usage?: { prompt_tokens?: number; completion_tokens?: number };
    };
    const fullText = (data.choices?.[0]?.message?.content ?? '').trim();
    if (fullText) params.onChunk?.(fullText);
    return {
      fullText,
      usage: {
        inputTokens: data.usage?.prompt_tokens ?? 0,
        outputTokens: data.usage?.completion_tokens ?? 0,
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
          choices?: Array<{ delta?: { content?: string } }>;
          usage?: { prompt_tokens?: number; completion_tokens?: number };
        };
        const delta = parsed.choices?.[0]?.delta?.content;
        if (delta) {
          fullText += delta;
          params.onChunk?.(delta);
        }
        if (parsed.usage) {
          usage.inputTokens = parsed.usage.prompt_tokens ?? usage.inputTokens;
          usage.outputTokens = parsed.usage.completion_tokens ?? usage.outputTokens;
        }
      } catch {
        // Skip malformed partial JSON frames.
      }
    },
    params.signal
  );

  return { fullText: fullText.trim(), usage };
}
