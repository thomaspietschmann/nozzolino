import { buildIndex } from '@notes-app/search';
import type { SearchIndex } from '@notes-app/search';
import type { NoteRecord } from '@notes-app/common';

/**
 * Build the search index. Preparing the texts is cheap at vault scale, so no
 * worker is involved; the promise keeps the store's latest-build-wins handling.
 */
export function buildIndexAsync(records: NoteRecord[]): Promise<SearchIndex> {
  return Promise.resolve(buildIndex(records));
}
