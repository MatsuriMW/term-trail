import {
  checkFileSchemeAccess,
  decodeBase64ToUint8Array,
  extractPdfTextFromBytes,
  isLocalFilePdf,
  isPdfUrl,
} from '../adapters/pdf';
import { requestOriginPermission } from '../ai/origin-permissions';
import type { TermLookupResult } from '../shared/models';

export interface PdfPanelRefs {
  cardEl: HTMLElement;
  metaEl: HTMLSpanElement;
  statusEl: HTMLParagraphElement;
  actionsEl: HTMLDivElement;
  actionBtnEl: HTMLButtonElement;
  recheckBtnEl: HTMLButtonElement;
  termsEl: HTMLDivElement;
  lookupBoxEl: HTMLDivElement;
  lookupTermEl: HTMLElement;
  lookupDescEl: HTMLParagraphElement;
  lookupSearchBtnEl: HTMLButtonElement;
  previewEl: HTMLDetailsElement;
  previewPreEl: HTMLPreElement;
  getActiveTab: () => { url: string; title: string; windowId?: number };
  showToast: (text: string) => void;
}

export function createPdfPanelController(refs: PdfPanelRefs) {
  let lastPdfUrl = '';
  let activePdfTerm = '';
  let activePdfText = '';
  let activePdfTabInfo: { url: string; title: string } = { url: '', title: '' };

  const lookupPdfTerm = async (term: string): Promise<void> => {
    activePdfTerm = term;
    refs.lookupTermEl.textContent = term;
    refs.lookupDescEl.textContent = '正在查询释义…';
    refs.lookupBoxEl.hidden = false;

    const idx = activePdfText.toLowerCase().indexOf(term.toLowerCase());
    const snippet =
      idx >= 0
        ? activePdfText
            .slice(Math.max(0, idx - 60), Math.min(activePdfText.length, idx + 140))
            .trim()
        : activePdfText.slice(0, 200).trim();

    try {
      const resp = (await chrome.runtime.sendMessage({
        type: 'TERM_LOOKUP_REQUEST',
        term,
        contextSnippet: snippet,
        url: activePdfTabInfo.url,
        title: activePdfTabInfo.title,
      })) as { ok?: boolean; result?: TermLookupResult; error?: string };
      if (resp?.ok && resp.result) {
        refs.lookupDescEl.textContent = resp.result.explanation;
      } else {
        refs.lookupDescEl.textContent =
          resp?.error ?? '暂未获取到释义，可点击「组内深挖」。';
      }
    } catch {
      refs.lookupDescEl.textContent = '查询异常，可点击「组内深挖」。';
    }
  };

  const extractAndRenderPdf = async (url: string, title: string): Promise<void> => {
    refs.statusEl.textContent = '正在读取 PDF 字节并调用本地 worker 解析文本层…';
    refs.actionsEl.hidden = true;
    refs.termsEl.hidden = true;
    refs.lookupBoxEl.hidden = true;
    refs.previewEl.hidden = true;

    const resp = (await chrome.runtime.sendMessage({
      type: 'PDF_FETCH_BYTES',
      url,
    })) as {
      ok?: boolean;
      base64?: string;
      needsPermission?: boolean;
      error?: string;
    };

    if (!resp?.ok || !resp.base64) {
      refs.statusEl.textContent = resp?.error ?? '无法读取 PDF 内容。';
      if (resp?.needsPermission) {
        refs.actionBtnEl.textContent = '授权当前域名并解析 PDF';
        refs.actionBtnEl.hidden = false;
        refs.recheckBtnEl.hidden = true;
        refs.actionsEl.hidden = false;
      }
      return;
    }

    try {
      const bytes = decodeBase64ToUint8Array(resp.base64);
      const extracted = await extractPdfTextFromBytes(bytes, { maxPages: 12 });
      activePdfText = extracted.fullText;
      activePdfTabInfo = { url, title };
      refs.metaEl.textContent = `${extracted.extractedPages}/${extracted.pageCount} 页`;

      if (!extracted.fullText) {
        refs.statusEl.textContent = '该 PDF 未检测到可复制文本层（可能为纯扫描图片）。';
        return;
      }

      refs.statusEl.textContent =
        '已提取文本层（本地 pdf.worker.min.mjs，零外链）。点击术语即可查词：';
      refs.termsEl.textContent = '';
      for (const term of extracted.candidateTerms) {
        const chip = document.createElement('button');
        chip.type = 'button';
        chip.className = 'pdf-term-chip';
        chip.textContent = term;
        chip.addEventListener('click', () => {
          void lookupPdfTerm(term);
        });
        refs.termsEl.append(chip);
      }
      refs.termsEl.hidden = extracted.candidateTerms.length === 0;
      refs.previewPreEl.textContent = extracted.fullText.slice(0, 2400);
      refs.previewEl.hidden = false;

      void chrome.runtime
        .sendMessage({
          type: 'PANEL_STORE_PAGE_SUMMARY',
          url,
          summary: extracted.fullText.slice(0, 1200),
        })
        .catch(() => {});
    } catch (err) {
      refs.statusEl.textContent = `PDF 文本层解析失败：${err instanceof Error ? err.message : String(err)}`;
    }
  };

  const refresh = async (url: string, title: string): Promise<void> => {
    if (!isPdfUrl(url)) {
      lastPdfUrl = '';
      refs.cardEl.hidden = true;
      return;
    }
    refs.cardEl.hidden = false;
    if (url === lastPdfUrl) return;
    lastPdfUrl = url;
    activePdfTabInfo = { url, title };
    refs.termsEl.hidden = true;
    refs.lookupBoxEl.hidden = true;
    refs.previewEl.hidden = true;
    refs.metaEl.textContent = '';

    if (isLocalFilePdf(url)) {
      const allowed = await checkFileSchemeAccess();
      if (!allowed) {
        refs.statusEl.textContent =
          '当前为本地 file:// PDF，尚未开启读取权限。请打开 chrome://extensions → Term Trail「详情」→ 开启「允许访问文件网址」，然后点击重新检测。';
        refs.actionBtnEl.hidden = true;
        refs.recheckBtnEl.hidden = false;
        refs.actionsEl.hidden = false;
        return;
      }
      await extractAndRenderPdf(url, title);
      return;
    }

    await extractAndRenderPdf(url, title);
  };

  const bindEvents = (): void => {
    refs.actionBtnEl.addEventListener('click', async () => {
      const { url, title } = refs.getActiveTab();
      if (!url) return;
      try {
        const granted = await requestOriginPermission(url);
        if (!granted) {
          refs.showToast('未授予该域名读取权限');
          return;
        }
        lastPdfUrl = '';
        await refresh(url, title);
      } catch (err) {
        refs.showToast(err instanceof Error ? err.message : '授权失败');
      }
    });

    refs.recheckBtnEl.addEventListener('click', () => {
      const { url, title } = refs.getActiveTab();
      lastPdfUrl = '';
      void refresh(url, title);
    });

    refs.lookupSearchBtnEl.addEventListener('click', () => {
      if (!activePdfTerm || !activePdfTabInfo.url) return;
      void chrome.runtime.sendMessage({
        type: 'TERM_SEARCH_OPEN',
        term: activePdfTerm,
        contextSnippet: activePdfText.slice(0, 200),
        sourceUrl: activePdfTabInfo.url,
        sourceTitle: activePdfTabInfo.title || 'PDF 文档',
        mode: 'search',
        windowId: refs.getActiveTab().windowId,
      });
    });
  };

  return { refresh, bindEvents };
}
