import type { SelectionContextResponse } from '../shared/models';
import { isExcludedTrailUrl } from '../shared/privacy';
import {
  runTermSearchDeepDive,
  type TermSearchDeepDiveDeps,
} from './search-deep-dive';
import type { TabLike } from './tab-group-orchestrator';

export const CONTEXT_MENU_DEEP_DIVE_ID = 'term-trail-deep-dive';
export const CONTEXT_MENU_DEEP_DIVE_TITLE = '组内深挖「%s」';
export const CONTEXT_MENU_DOCUMENT_PATTERNS = [
  'http://*/*',
  'https://*/*',
  'file:///*',
] as const;

const SELECTION_CONTEXT_TIMEOUT_MS = 250;
const MAX_MENU_TERM_CODEPOINTS = 80;

export interface ContextMenusApi {
  removeAll(callback?: () => void): void;
  create(
    createProperties: chrome.contextMenus.CreateProperties,
    callback?: () => void
  ): number | string;
}

export interface ContextMenuClickDeps extends TermSearchDeepDiveDeps {
  requestSelectionContext?: (
    tabId: number,
    selectionText: string
  ) => Promise<SelectionContextResponse | null>;
}

export function normalizeContextMenuTerm(raw: string | undefined): string {
  if (!raw) return '';
  const collapsed = raw.replace(/\s+/g, ' ').trim();
  if (!collapsed) return '';
  return Array.from(collapsed).slice(0, MAX_MENU_TERM_CODEPOINTS).join('');
}

/**
 * Registers exactly ONE top-level selection item (no parentId or sibling items)
 * so Chrome promotes it directly to the top level instead of folding into a submenu.
 */
export function registerDeepDiveContextMenu(api: ContextMenusApi): void {
  api.removeAll(() => {
    if (typeof chrome !== 'undefined') void chrome.runtime?.lastError;
    api.create(
      {
        id: CONTEXT_MENU_DEEP_DIVE_ID,
        title: CONTEXT_MENU_DEEP_DIVE_TITLE,
        contexts: ['selection'],
        documentUrlPatterns: [...CONTEXT_MENU_DOCUMENT_PATTERNS],
      },
      () => {
        if (typeof chrome !== 'undefined') void chrome.runtime?.lastError;
      }
    );
  });
}

export async function requestTabSelectionContext(
  tabId: number,
  selectionText: string
): Promise<SelectionContextResponse | null> {
  if (typeof chrome === 'undefined' || typeof chrome.tabs?.sendMessage !== 'function') {
    return null;
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const response = await Promise.race([
      chrome.tabs.sendMessage(tabId, {
        type: 'GET_SELECTION_CONTEXT',
        selectionText,
      }) as Promise<SelectionContextResponse | undefined>,
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), SELECTION_CONTEXT_TIMEOUT_MS);
      }),
    ]);
    if (!response || !response.ok) return null;
    return response;
  } catch {
    return null;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export async function handleContextMenuDeepDive(
  deps: ContextMenuClickDeps,
  info: Pick<chrome.contextMenus.OnClickData, 'menuItemId' | 'selectionText' | 'pageUrl'>,
  tab?: TabLike
): Promise<TabLike | null> {
  if (info.menuItemId !== CONTEXT_MENU_DEEP_DIVE_ID) {
    return null;
  }

  const term = normalizeContextMenuTerm(info.selectionText);
  if (!term || tab?.id === undefined || tab.windowId === undefined) {
    return null;
  }

  const fallbackUrl = (info.pageUrl || tab.url || '').trim();
  if (!fallbackUrl || isExcludedTrailUrl(fallbackUrl)) {
    return null;
  }

  const ctx = deps.requestSelectionContext
    ? await deps.requestSelectionContext(tab.id, term).catch(() => null)
    : null;

  const sourceUrl = (ctx?.sourceUrl || fallbackUrl).trim();
  if (!sourceUrl || isExcludedTrailUrl(sourceUrl)) {
    return null;
  }

  const sourceTitle = (ctx?.sourceTitle || tab.title || fallbackUrl).trim();
  const contextSnippet = (ctx?.contextSnippet ?? '').trim().slice(0, 200);

  return runTermSearchDeepDive(deps, {
    sourceTab: tab,
    sourceUrl,
    sourceTitle,
    term,
    contextSnippet,
    mode: 'search',
    anchorScopeId: ctx?.anchorScopeId,
    isMultiTopicFeed: ctx?.isMultiTopicFeed,
  });
}
