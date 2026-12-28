export interface SseEvent {
  event?: string;
  data: string;
}

/**
 * Incremental Server-Sent Events parser safe for arbitrary chunk splits and
 * multi-byte UTF-8 sequences.
 */
export async function parseSseStream(
  stream: ReadableStream<Uint8Array>,
  onEvent: (event: SseEvent) => void,
  signal?: AbortSignal
): Promise<void> {
  const reader = stream.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';
  let currentEvent: string | undefined;
  let dataLines: string[] = [];

  const flushEvent = (): boolean => {
    if (dataLines.length === 0) {
      currentEvent = undefined;
      return false;
    }
    const data = dataLines.join('\n');
    const event = currentEvent;
    currentEvent = undefined;
    dataLines = [];
    if (data.trim() === '[DONE]') {
      return true;
    }
    onEvent({ event, data });
    return false;
  };

  const processLine = (rawLine: string): boolean => {
    const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
    if (line === '') {
      return flushEvent();
    }
    if (line.startsWith(':')) {
      return false;
    }
    const colonIdx = line.indexOf(':');
    const field = colonIdx >= 0 ? line.slice(0, colonIdx) : line;
    let value = colonIdx >= 0 ? line.slice(colonIdx + 1) : '';
    if (value.startsWith(' ')) {
      value = value.slice(1);
    }
    if (field === 'event') {
      currentEvent = value.trim() || undefined;
    } else if (field === 'data') {
      dataLines.push(value);
    }
    return false;
  };

  try {
    while (true) {
      if (signal?.aborted) {
        await reader.cancel().catch(() => {});
        return;
      }
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      let newlineIdx = buffer.indexOf('\n');
      while (newlineIdx >= 0) {
        const line = buffer.slice(0, newlineIdx);
        buffer = buffer.slice(newlineIdx + 1);
        const reachedDone = processLine(line);
        if (reachedDone) {
          await reader.cancel().catch(() => {});
          return;
        }
        newlineIdx = buffer.indexOf('\n');
      }
    }

    buffer += decoder.decode();
    if (buffer.length > 0) {
      processLine(buffer);
    }
    flushEvent();
  } finally {
    reader.releaseLock();
  }
}
