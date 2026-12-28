import {
  BuiltInNanoSessionManager,
  checkNanoAvailability,
  formatNanoDownloadError,
} from '../ai/providers/builtin-nano';
import { BuiltInSummarizerManager } from '../ai/providers/builtin-summarizer';
import type { NanoBridgeRequest, NanoBridgeResponse } from '../shared/models';

export interface NanoBannerRefs {
  bannerEl: HTMLDivElement;
  bannerTextEl: HTMLSpanElement;
  downloadBtnEl: HTMLButtonElement;
  showToast: (text: string) => void;
}

export function createNanoBridgeController(refs: NanoBannerRefs) {
  const nanoManager = new BuiltInNanoSessionManager();
  const summarizerManager = new BuiltInSummarizerManager();
  let nanoBridgePort: chrome.runtime.Port | null = null;

  const connect = (): void => {
    try {
      const port = chrome.runtime.connect({ name: 'nano-window-bridge' });
      nanoBridgePort = port;
      port.onMessage.addListener((rawMsg: unknown) => {
        const req = rawMsg as NanoBridgeRequest | undefined;
        if (!req || typeof req !== 'object') return;

        const send = (payload: NanoBridgeResponse): void => {
          try {
            port.postMessage(payload);
          } catch {
            // Port closed; ignore.
          }
        };

        if (req.type === 'NANO_BRIDGE_SUMMARIZE') {
          void summarizerManager
            .summarizeKeyPoints(req.text, req.context)
            .then((fullText) =>
              send({ type: 'done', requestId: req.requestId, fullText })
            )
            .catch((err: unknown) =>
              send({
                type: 'error',
                requestId: req.requestId,
                message: err instanceof Error ? err.message : String(err),
              })
            );
          return;
        }

        if (req.type === 'NANO_BRIDGE_PROMPT') {
          void nanoManager
            .promptStream({
              systemPrompt: req.systemPrompt,
              userPrompt: req.userPrompt,
              responseConstraint: req.responseConstraint,
              onChunk: (delta) =>
                send({ type: 'chunk', requestId: req.requestId, delta }),
            })
            .then((res) =>
              send({
                type: 'done',
                requestId: req.requestId,
                fullText: res.fullText,
              })
            )
            .catch((err: unknown) =>
              send({
                type: 'error',
                requestId: req.requestId,
                message: err instanceof Error ? err.message : String(err),
              })
            );
        }
      });
      port.onDisconnect.addListener(() => {
        if (nanoBridgePort === port) nanoBridgePort = null;
      });
    } catch {
      nanoBridgePort = null;
    }
  };

  const refreshBanner = async (): Promise<void> => {
    const state = await checkNanoAvailability(2000);
    if (state === 'downloadable') {
      refs.bannerTextEl.textContent = '端侧 Gemini Nano 可下载';
      refs.bannerTextEl.removeAttribute('title');
      refs.downloadBtnEl.hidden = false;
      refs.downloadBtnEl.disabled = false;
      refs.downloadBtnEl.textContent = '下载模型';
      refs.bannerEl.hidden = false;
    } else if (state === 'downloading') {
      refs.bannerTextEl.textContent = 'Gemini Nano 正在下载…';
      refs.bannerTextEl.removeAttribute('title');
      refs.downloadBtnEl.hidden = true;
      refs.bannerEl.hidden = false;
    } else {
      refs.bannerEl.hidden = true;
    }
  };

  const bindEvents = (): void => {
    refs.downloadBtnEl.addEventListener('click', async () => {
      refs.downloadBtnEl.disabled = true;
      refs.downloadBtnEl.textContent = '准备中…';
      refs.bannerTextEl.removeAttribute('title');
      try {
        const ok = await nanoManager.downloadWithGesture((percent) => {
          refs.bannerTextEl.textContent = `Gemini Nano 下载 ${percent}%`;
        });
        if (ok) {
          refs.bannerEl.hidden = true;
          refs.showToast('Gemini Nano 已就绪');
        } else {
          refs.downloadBtnEl.disabled = false;
          refs.downloadBtnEl.textContent = '下载模型';
          refs.showToast('当前环境不支持端侧下载');
        }
      } catch (err) {
        const rawDetail =
          err instanceof Error ? `${err.name}: ${err.message}` : String(err);
        refs.downloadBtnEl.disabled = false;
        refs.downloadBtnEl.textContent = '重试下载';
        refs.bannerTextEl.textContent = formatNanoDownloadError(err);
        refs.bannerTextEl.title = rawDetail;
      }
    });

    window.addEventListener('unload', () => {
      nanoManager.dispose();
      summarizerManager.dispose();
    });
  };

  return { connect, refreshBanner, bindEvents };
}
