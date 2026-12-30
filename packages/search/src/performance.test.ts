/** Guards the "several hundred notes" scale of the spec; the limits are generous. */
import { describe, it, expect } from 'vitest';
import type { NoteRecord } from '@notes-app/common';
import { buildIndex, search, matchTags } from './searchIndex.js';

const COUNT = 800;
const WORDS = 'server client host invoice meeting garden recipe travel budget idea'.split(' ');

const notes: NoteRecord[] = Array.from({ length: COUNT }, (_, i) => ({
  id: `id-${i}`,
  path: `Note ${i}.md`,
  title: `Note ${i} ${WORDS[i % WORDS.length]}`,
  emoji: null,
  tags: [`tag-${i % 40}`],
  outlinks: [],
  modified: new Date(0),
  bodyText: Array.from({ length: 400 }, (_, w) => WORDS[(i + w) % WORDS.length]).join(' ') + ` **marker-${i}**`,
}));

describe(`search with ${COUNT} notes`, () => {
  it('indexes and answers queries quickly', () => {
    let start = performance.now();
    const index = buildIndex(notes);
    expect(performance.now() - start).toBeLessThan(5000);

    start = performance.now();
    expect(search(index, 'marker-799')).toHaveLength(1);
    expect(search(index, 'invoice meeting')).toHaveLength(COUNT);
    expect(matchTags(notes, 'tag-3').length).toBeGreaterThan(1);
    expect(performance.now() - start).toBeLessThan(2000);
  });
});
