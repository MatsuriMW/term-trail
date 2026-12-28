import type { SiteAdapter } from '../shared/models';
import { GenericAdapter } from './generic';
import { XTwitterAdapter } from './x-twitter';

export function selectSiteAdapter(url: URL, doc: Document): SiteAdapter | null {
  const xAdapter = new XTwitterAdapter(doc);
  if (xAdapter.match(url)) {
    return xAdapter;
  }

  const genericAdapter = new GenericAdapter(doc);
  if (genericAdapter.match(url) && genericAdapter.shouldActivate()) {
    return genericAdapter;
  }

  return null;
}
