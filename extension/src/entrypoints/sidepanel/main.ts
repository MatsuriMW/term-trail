import { getDb, readDbTableCounts } from '../../shared/db';

const metaEl = document.getElementById('db-meta') as HTMLParagraphElement;

void readDbTableCounts(getDb())
  .then((counts) => {
    metaEl.textContent = `${Object.keys(counts).length} 张表已就绪`;
  })
  .catch((err: unknown) => {
    metaEl.textContent = err instanceof Error ? err.message : String(err);
  });
