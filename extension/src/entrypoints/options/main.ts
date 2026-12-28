import {
  defaultBaseUrlForProvider,
  defaultModelForProvider,
  listGrantedOptionalOrigins,
  requestOriginPermission,
  revokeOriginPermission,
} from '../../ai/origin-permissions';
import {
  BuiltInNanoSessionManager,
  checkNanoAvailability,
  formatNanoDownloadError,
} from '../../ai/providers/builtin-nano';
import {
  readAiSettings,
  saveAiSettings,
  toPublicAiPreferences,
} from '../../ai/settings-store';
import {
  SETTINGS_KEY_SEARCH_SUFFIX,
  SETTINGS_KEY_SELECTION_POPUP,
} from '../../shared/constants';
import { getDb } from '../../shared/db';
import { normalizeSearchSuffix } from '../../shared/interaction-prefs';
import type {
  AiSettings,
  ExplanationDepth,
  LlmProviderKind,
  ModelSlotConfig,
} from '../../shared/models';

const nanoManager = new BuiltInNanoSessionManager();

interface SlotDomRefs {
  providerEl: HTMLSelectElement;
  modelEl: HTMLInputElement;
  baseUrlWrapEl: HTMLLabelElement;
  baseUrlEl: HTMLInputElement;
  apiKeyWrapEl: HTMLLabelElement;
  apiKeyEl: HTMLInputElement;
  saveBtnEl: HTMLButtonElement;
  testBtnEl: HTMLButtonElement;
  statusEl: HTMLSpanElement;
}

const fastRefs: SlotDomRefs = {
  providerEl: document.getElementById('fast-provider') as HTMLSelectElement,
  modelEl: document.getElementById('fast-model') as HTMLInputElement,
  baseUrlWrapEl: document.getElementById('fast-baseurl-wrap') as HTMLLabelElement,
  baseUrlEl: document.getElementById('fast-baseurl') as HTMLInputElement,
  apiKeyWrapEl: document.getElementById('fast-apikey-wrap') as HTMLLabelElement,
  apiKeyEl: document.getElementById('fast-apikey') as HTMLInputElement,
  saveBtnEl: document.getElementById('fast-save-btn') as HTMLButtonElement,
  testBtnEl: document.getElementById('fast-test-btn') as HTMLButtonElement,
  statusEl: document.getElementById('fast-status') as HTMLSpanElement,
};

const deepRefs: SlotDomRefs = {
  providerEl: document.getElementById('deep-provider') as HTMLSelectElement,
  modelEl: document.getElementById('deep-model') as HTMLInputElement,
  baseUrlWrapEl: document.getElementById('deep-baseurl-wrap') as HTMLLabelElement,
  baseUrlEl: document.getElementById('deep-baseurl') as HTMLInputElement,
  apiKeyWrapEl: document.getElementById('deep-apikey-wrap') as HTMLLabelElement,
  apiKeyEl: document.getElementById('deep-apikey') as HTMLInputElement,
  saveBtnEl: document.getElementById('deep-save-btn') as HTMLButtonElement,
  testBtnEl: document.getElementById('deep-test-btn') as HTMLButtonElement,
  statusEl: document.getElementById('deep-status') as HTMLSpanElement,
};

const nanoStatePillEl = document.getElementById('nano-state-pill') as HTMLSpanElement;
const nanoDownloadBtnEl = document.getElementById('nano-download-btn') as HTMLButtonElement;
const nanoRecheckBtnEl = document.getElementById('nano-recheck-btn') as HTMLButtonElement;
const nanoStatusEl = document.getElementById('nano-status') as HTMLSpanElement;

const defaultDepthEl = document.getElementById('default-depth') as HTMLSelectElement;
const selectionPopupEl = document.getElementById('selection-popup-toggle') as HTMLInputElement;
const searchSuffixEl = document.getElementById('search-query-suffix') as HTMLInputElement;
const showPromptPreviewEl = document.getElementById('show-prompt-preview') as HTMLInputElement;
const prefsSaveBtnEl = document.getElementById('prefs-save-btn') as HTMLButtonElement;
const prefsStatusEl = document.getElementById('prefs-status') as HTMLSpanElement;

const usageMonthEl = document.getElementById('usage-month') as HTMLSpanElement;
const usageStatsEl = document.getElementById('usage-stats') as HTMLDListElement;
const originsListEl = document.getElementById('origins-list') as HTMLUListElement;

let currentSettings: AiSettings;

function setStatus(
  el: HTMLSpanElement,
  text: string,
  tone: 'neutral' | 'ok' | 'err' = 'neutral'
): void {
  el.textContent = text;
  el.classList.toggle('is-ok', tone === 'ok');
  el.classList.toggle('is-err', tone === 'err');
}

function needsBaseUrl(provider: LlmProviderKind): boolean {
  return provider !== 'builtin_nano' && provider !== 'wiki_mdn';
}

function needsApiKey(provider: LlmProviderKind): boolean {
  return (
    provider === 'openai_compatible' ||
    provider === 'anthropic' ||
    provider === 'gemini'
  );
}

function applySlotVisibility(refs: SlotDomRefs): void {
  const provider = refs.providerEl.value as LlmProviderKind;
  refs.baseUrlWrapEl.hidden = !needsBaseUrl(provider);
  refs.apiKeyWrapEl.hidden = !needsApiKey(provider);
  refs.saveBtnEl.textContent = needsBaseUrl(provider)
    ? '保存并授权单域'
    : '保存槽位';
}

function fillSlotForm(refs: SlotDomRefs, slot: ModelSlotConfig): void {
  refs.providerEl.value = slot.provider;
  refs.modelEl.value = slot.model;
  refs.baseUrlEl.value = slot.baseUrl ?? defaultBaseUrlForProvider(slot.provider) ?? '';
  refs.apiKeyEl.value = slot.apiKey ?? '';
  applySlotVisibility(refs);
}

function readSlotFromForm(refs: SlotDomRefs): ModelSlotConfig {
  const provider = refs.providerEl.value as LlmProviderKind;
  const model = refs.modelEl.value.trim() || defaultModelForProvider(provider);
  const rawBaseUrl = refs.baseUrlEl.value.trim();
  const rawApiKey = refs.apiKeyEl.value.trim();
  return {
    provider,
    model,
    baseUrl: needsBaseUrl(provider)
      ? rawBaseUrl || defaultBaseUrlForProvider(provider)
      : undefined,
    apiKey: needsApiKey(provider) ? rawApiKey || undefined : undefined,
  };
}

async function broadcastPublicAiPrefs(
  settings: AiSettings,
  selectionPopup?: boolean
): Promise<void> {
  const publicAiPrefs = toPublicAiPreferences(settings);
  const payload: {
    type: 'SETTINGS_UPDATED';
    publicAiPrefs: ReturnType<typeof toPublicAiPreferences>;
    selectionPopup?: boolean;
  } = { type: 'SETTINGS_UPDATED', publicAiPrefs };
  if (typeof selectionPopup === 'boolean') {
    payload.selectionPopup = selectionPopup;
  }
  const tabs = await chrome.tabs.query({});
  for (const tab of tabs) {
    if (tab.id !== undefined) {
      void chrome.tabs.sendMessage(tab.id, payload).catch(() => {});
    }
  }
}

function bindSlot(refs: SlotDomRefs, slotKey: 'fastSlot' | 'deepSlot'): void {
  refs.providerEl.addEventListener('change', () => {
    const nextProvider = refs.providerEl.value as LlmProviderKind;
    refs.modelEl.value = defaultModelForProvider(nextProvider);
    refs.baseUrlEl.value = defaultBaseUrlForProvider(nextProvider) ?? '';
    applySlotVisibility(refs);
    setStatus(refs.statusEl, '');
  });

  refs.saveBtnEl.addEventListener('click', async () => {
    const slot = readSlotFromForm(refs);

    // Request optional host permission inside this user click gesture BEFORE async storage work.
    let permissionNote = '';
    if (needsBaseUrl(slot.provider) && slot.baseUrl) {
      try {
        const granted = await requestOriginPermission(slot.baseUrl);
        if (!granted) {
          setStatus(refs.statusEl, '未授予该域名权限，已取消启用', 'err');
          return;
        }
        permissionNote = ` · 已授权 ${new URL(slot.baseUrl).origin}`;
      } catch (err) {
        setStatus(
          refs.statusEl,
          err instanceof Error ? err.message : 'Base URL 格式无效',
          'err'
        );
        return;
      }
    }

    currentSettings = await saveAiSettings({
      ...currentSettings,
      [slotKey]: slot,
    });
    await broadcastPublicAiPrefs(currentSettings);
    await refreshOrigins();
    setStatus(refs.statusEl, `已保存${permissionNote}`, 'ok');
  });

  refs.testBtnEl.addEventListener('click', async () => {
    const slot = readSlotFromForm(refs);
    setStatus(refs.statusEl, '正在测试连接…');
    try {
      const resp = (await chrome.runtime.sendMessage({
        type: 'AI_TEST_CONNECTION',
        slot,
      })) as {
        ok?: boolean;
        result?: { ok: boolean; latencyMs: number; detail: string };
        error?: string;
      };
      if (resp?.ok && resp.result) {
        setStatus(
          refs.statusEl,
          `${resp.result.detail} (${resp.result.latencyMs}ms)`,
          resp.result.ok ? 'ok' : 'err'
        );
      } else {
        setStatus(refs.statusEl, resp?.error ?? '测试失败', 'err');
      }
    } catch (err) {
      setStatus(
        refs.statusEl,
        err instanceof Error ? err.message : String(err),
        'err'
      );
    }
  });
}

async function refreshNanoState(): Promise<void> {
  nanoStatePillEl.textContent = '探测中…';
  const state = await checkNanoAvailability(2500);
  nanoStatePillEl.textContent = state;
  if (state === 'downloadable') {
    nanoDownloadBtnEl.hidden = false;
    nanoDownloadBtnEl.disabled = false;
    setStatus(nanoStatusEl, '模型可下载，请点击左侧按钮开始');
  } else if (state === 'available') {
    nanoDownloadBtnEl.hidden = true;
    setStatus(nanoStatusEl, '端侧 Gemini Nano 已就绪，可离线推理', 'ok');
  } else if (state === 'downloading') {
    nanoDownloadBtnEl.hidden = true;
    setStatus(nanoStatusEl, '正在下载模型，请稍候…');
  } else {
    nanoDownloadBtnEl.hidden = true;
    setStatus(nanoStatusEl, '当前环境暂不可用，会自动回退 Wiki/MDN 或 BYOK');
  }
}

nanoDownloadBtnEl.addEventListener('click', async () => {
  nanoDownloadBtnEl.disabled = true;
  setStatus(nanoStatusEl, '正在启动下载…');
  try {
    const ok = await nanoManager.downloadWithGesture((percent) => {
      setStatus(nanoStatusEl, `正在下载 Gemini Nano：${percent}%`);
    });
    if (ok) {
      await refreshNanoState();
    } else {
      setStatus(nanoStatusEl, '当前浏览器不支持端侧模型下载', 'err');
    }
  } catch (err) {
    nanoDownloadBtnEl.disabled = false;
    nanoStatusEl.title = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
    setStatus(nanoStatusEl, formatNanoDownloadError(err), 'err');
  }
});

nanoRecheckBtnEl.addEventListener('click', () => {
  void refreshNanoState();
});

prefsSaveBtnEl.addEventListener('click', async () => {
  currentSettings = await saveAiSettings({
    ...currentSettings,
    explanationDepth: defaultDepthEl.value as ExplanationDepth,
    showPromptPreview: showPromptPreviewEl.checked,
  });
  const normalizedSuffix = normalizeSearchSuffix(searchSuffixEl.value);
  searchSuffixEl.value = normalizedSuffix;
  await chrome.storage.local.set({
    [SETTINGS_KEY_SELECTION_POPUP]: selectionPopupEl.checked,
    [SETTINGS_KEY_SEARCH_SUFFIX]: normalizedSuffix,
  });
  await broadcastPublicAiPrefs(currentSettings, selectionPopupEl.checked);
  setStatus(prefsStatusEl, '偏好已保存并同步到已打开网页', 'ok');
});

chrome.storage?.onChanged?.addListener((changes, area) => {
  if (area !== 'local') return;
  if (changes[SETTINGS_KEY_SELECTION_POPUP]) {
    selectionPopupEl.checked = Boolean(
      changes[SETTINGS_KEY_SELECTION_POPUP].newValue
    );
  }
  if (changes[SETTINGS_KEY_SEARCH_SUFFIX]) {
    searchSuffixEl.value = normalizeSearchSuffix(
      changes[SETTINGS_KEY_SEARCH_SUFFIX].newValue
    );
  }
});

async function refreshUsageStats(): Promise<void> {
  const now = new Date();
  const monthKey = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
  usageMonthEl.textContent = monthKey;
  const stats = await getDb().usageStats.get(monthKey);
  const items: Array<[string, number]> = [
    ['外部请求', stats?.requests ?? 0],
    ['缓存命中', stats?.cacheHits ?? 0],
    ['输入 Token', stats?.inputTokens ?? 0],
    ['输出 Token', stats?.outputTokens ?? 0],
  ];
  usageStatsEl.textContent = '';
  for (const [label, value] of items) {
    const cell = document.createElement('div');
    cell.className = 'stat-cell';
    const dt = document.createElement('dt');
    dt.textContent = label;
    const dd = document.createElement('dd');
    dd.textContent = String(value);
    cell.append(dt, dd);
    usageStatsEl.append(cell);
  }
}

async function refreshOrigins(): Promise<void> {
  const origins = await listGrantedOptionalOrigins();
  originsListEl.textContent = '';
  if (origins.length === 0) {
    const li = document.createElement('li');
    li.className = 'origin-empty';
    li.textContent = '暂无已授权的自定义网关域名（仅保留静态 Wikipedia / MDN）。';
    originsListEl.append(li);
    return;
  }

  for (const origin of origins) {
    const li = document.createElement('li');
    li.className = 'origin-item';
    const span = document.createElement('span');
    span.className = 'origin-pattern';
    span.textContent = origin;
    const revokeBtn = document.createElement('button');
    revokeBtn.type = 'button';
    revokeBtn.className = 'btn';
    revokeBtn.textContent = '撤销授权';
    revokeBtn.addEventListener('click', async () => {
      await revokeOriginPermission(origin);
      await refreshOrigins();
    });
    li.append(span, revokeBtn);
    originsListEl.append(li);
  }
}

async function init(): Promise<void> {
  currentSettings = await readAiSettings();
  fillSlotForm(fastRefs, currentSettings.fastSlot);
  fillSlotForm(deepRefs, currentSettings.deepSlot);
  defaultDepthEl.value = currentSettings.explanationDepth;
  showPromptPreviewEl.checked = currentSettings.showPromptPreview;
  try {
    const stored = await chrome.storage.local.get([
      SETTINGS_KEY_SELECTION_POPUP,
      SETTINGS_KEY_SEARCH_SUFFIX,
    ]);
    selectionPopupEl.checked = Boolean(stored[SETTINGS_KEY_SELECTION_POPUP]);
    searchSuffixEl.value = normalizeSearchSuffix(stored[SETTINGS_KEY_SEARCH_SUFFIX]);
  } catch {
    selectionPopupEl.checked = false;
    searchSuffixEl.value = normalizeSearchSuffix(undefined);
  }

  bindSlot(fastRefs, 'fastSlot');
  bindSlot(deepRefs, 'deepSlot');

  await Promise.all([refreshNanoState(), refreshUsageStats(), refreshOrigins()]);
}

window.addEventListener('unload', () => {
  nanoManager.dispose();
});

void init();
