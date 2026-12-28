import { BLIND_SPOT_THRESHOLD } from '../shared/mastery';
import type { TermMasteryEntry } from '../shared/models';

export function renderMasteryView(params: {
  container: HTMLDivElement;
  entries: TermMasteryEntry[];
  showKnown: boolean;
  onUpdated: () => Promise<void>;
  showToast: (text: string) => void;
}): void {
  params.container.textContent = '';
  const visible = params.entries.filter((entry) =>
    params.showKnown ? true : entry.status === 'learning'
  );
  if (visible.length === 0) {
    const empty = document.createElement('p');
    empty.className = 'mastery-empty';
    empty.textContent = params.showKnown
      ? '还没有查询过任何术语。'
      : '暂无待复习的盲区词。反复查阅同一术语（≥ 2 次）会自动沉淀在这里。';
    params.container.append(empty);
    return;
  }

  for (const entry of visible) {
    const isKnown = entry.status === 'known';
    const isBlind = !isKnown && entry.lookupCount >= BLIND_SPOT_THRESHOLD;
    const row = document.createElement('article');
    row.className = 'mastery-item';
    if (isBlind) row.classList.add('is-blindspot');
    if (isKnown) row.classList.add('is-known');

    const info = document.createElement('div');
    info.className = 'mastery-info';
    const term = document.createElement('strong');
    term.className = 'mastery-term';
    term.textContent = entry.term;
    const meta = document.createElement('span');
    meta.className = 'mastery-meta';
    meta.textContent = isKnown
      ? `已懂 · 历史查阅 ${entry.lookupCount} 次`
      : isBlind
        ? `盲区词 · 已查 ${entry.lookupCount} 次`
        : `学习中 · 已查 ${entry.lookupCount} 次`;
    info.append(term, meta);

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'mini-btn';
    btn.textContent = isKnown ? '恢复学习' : '标为已懂';
    btn.addEventListener('click', async () => {
      await chrome.runtime.sendMessage({
        type: 'TERM_MASTERY_SET',
        term: entry.term,
        status: isKnown ? 'learning' : 'known',
      });
      await params.onUpdated();
      params.showToast(isKnown ? '已恢复标注' : '已标记为已懂并静默高亮');
    });

    row.append(info, btn);
    params.container.append(row);
  }
}
