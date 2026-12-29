/** Guards the "several hundred notes" scale of the spec; the limits are generous. */
import { describe, it, expect } from 'vitest';
import type { NoteRecord } from '@notes-app/common';
import { buildElements, neighbourhood, getRelTypes } from './buildGraph.js';
import { elementsSignature, relationshipsOf } from './graphNav.js';

const COUNT = 800;

const notes: NoteRecord[] = Array.from({ length: COUNT }, (_, i) => ({
  id: `id-${i}`,
  path: `Note ${i}.md`,
  title: `Note ${i}`,
  emoji: null,
  tags: [],
  outlinks: [1, 7, 31].map((step, k) => ({
    targetTitle: `Note ${(i + step) % COUNT}`,
    relationshipType: ['references', 'hosts', 'client of'][k]!,
  })),
  modified: new Date(0),
  bodyText: '',
}));

describe(`graph building with ${COUNT} notes`, () => {
  it('builds, expands and fingerprints the graph quickly', () => {
    const start = performance.now();
    const elements = buildElements(notes);
    const near = neighbourhood(elements, 'id-0', 3);
    getRelTypes(elements);
    elementsSignature(elements);
    relationshipsOf(notes, 'id-0');
    const elapsed = performance.now() - start;

    expect(elements).toHaveLength(COUNT * 4);
    expect(near.length).toBeGreaterThan(10);
    expect(elapsed).toBeLessThan(1000);
  });
});
