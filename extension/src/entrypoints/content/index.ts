import './style.css';
import { defineContentScript } from 'wxt/utils/define-content-script';
import { createShadowRootUi } from 'wxt/utils/content-script-ui/shadow-root';
import {
  TERM_HIGHLIGHT_NAME,
  injectHighlightStyles,
  removeHighlightStyles,
} from '../../shared/highlight-style';
import type { SwToContentMessage } from '../../shared/models';

export default defineContentScript({
  matches: ['http://*/*', 'https://*/*'],
  excludeMatches: [
    '*://mail.google.com/*',
    '*://outlook.live.com/*',
    '*://*.1password.com/*',
    '*://*.bitwarden.com/*',
    '*://localhost/*',
    '*://127.0.0.1/*',
  ],
  runAt: 'document_idle',
  cssInjectionMode: 'ui',

  async main(ctx) {
    injectHighlightStyles(document);

    const ui = await createShadowRootUi(ctx, {
      name: 'term-trail-m0-ui',
      position: 'inline',
      anchor: 'body',
      append: 'last',
      onMount(container) {
        const pill = document.createElement('section');
        pill.className = 'tt-pill';
        const openBtn = document.createElement('button');
        openBtn.type = 'button';
        openBtn.className = 'tt-btn tt-btn-primary';
        openBtn.textContent = '打开思维链';
        openBtn.addEventListener('click', () => {
          void chrome.runtime.sendMessage({ type: 'OPEN_SIDE_PANEL' });
        });
        pill.append(openBtn);
        container.append(pill);
        return pill;
      },
      onRemove(pill) {
        pill?.remove();
      },
    });
    ui.mount();

    const onNavigateSuccess = (): void => {
      CSS.highlights?.delete(TERM_HIGHLIGHT_NAME);
      injectHighlightStyles(document);
    };
    window.navigation?.addEventListener('navigatesuccess', onNavigateSuccess);

    const onRuntimeMessage = (rawMsg: unknown): void => {
      const msg = rawMsg as SwToContentMessage | undefined;
      if (msg?.type === 'SPA_NAVIGATED') onNavigateSuccess();
    };
    chrome.runtime.onMessage.addListener(onRuntimeMessage);

    ctx.onInvalidated(() => {
      window.navigation?.removeEventListener('navigatesuccess', onNavigateSuccess);
      chrome.runtime.onMessage.removeListener(onRuntimeMessage);
      CSS.highlights?.delete(TERM_HIGHLIGHT_NAME);
      removeHighlightStyles(document);
    });
  },
});
