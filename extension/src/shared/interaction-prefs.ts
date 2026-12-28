import { DEFAULT_SEARCH_SUFFIX } from './constants';

export function normalizeSearchSuffix(raw: unknown): string {
  if (typeof raw !== 'string') {
    return DEFAULT_SEARCH_SUFFIX;
  }
  return raw.trim();
}

export function applySearchQuerySuffix(
  baseQuery: string,
  suffix: string = DEFAULT_SEARCH_SUFFIX
): string {
  const cleanQuery = baseQuery.trim();
  const cleanSuffix = suffix.trim();
  if (!cleanQuery || !cleanSuffix) {
    return cleanQuery;
  }
  const normalizedQuery = cleanQuery
    .toLowerCase()
    .replace(/[？?！!。.\s]+$/u, '');
  const normalizedSuffix = cleanSuffix.toLowerCase();
  if (
    normalizedQuery === normalizedSuffix ||
    normalizedQuery.endsWith(normalizedSuffix)
  ) {
    return cleanQuery;
  }
  return `${cleanQuery} ${cleanSuffix}`;
}

export function shouldOpenSelectionCard(input: {
  selectionPopupEnabled: boolean;
  altKey: boolean;
  selectedText: string;
}): boolean {
  if (!input.selectionPopupEnabled && !input.altKey) {
    return false;
  }
  const trimmed = input.selectedText.trim();
  return trimmed.length >= 2 && trimmed.length <= 24;
}
