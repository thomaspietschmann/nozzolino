import { describe, it, expect } from 'vitest';
import type { NoteRecord, Outlink } from '@notes-app/common';
import { buildElements } from './buildGraph.js';
import { elementsSignature, relationshipsOf, pinchDepthStep } from './graphNav.js';

const note = (title: string, outlinks: Outlink[] = [], bodyText = ''): NoteRecord => ({
  id: title.toLowerCase(),
  path: `${title}.md`,
  title,
  emoji: null,
  tags: [],
  outlinks,
  modified: new Date(0),
  bodyText,
});
const link = (targetTitle: string, relationshipType: string | null = null): Outlink => ({
  targetTitle,
  relationshipType,
});

describe('elementsSignature()', () => {
  it('ignores note content and order, but not links', () => {
    const sign = (notes: NoteRecord[]) => elementsSignature(buildElements(notes));
    const before = sign([note('A', [link('B')]), note('B')]);
    expect(sign([note('B', [], 'edited'), note('A', [link('B')], 'x')])).toBe(before);
    expect(sign([note('A', [link('B', 'hosts')]), note('B')])).not.toBe(before);
  });
});

describe('relationshipsOf()', () => {
  it('separates outgoing links from incoming back-references, with types', () => {
    const notes = [
      note('A', [link('b', 'hosts'), link('Missing')]),
      note('B'),
      note('C', [link('A', 'client of')]),
    ];
    expect(relationshipsOf(notes, 'a')).toEqual({
      outgoing: [
        { id: 'b', title: 'B', type: 'hosts' },
        { id: null, title: 'Missing', type: null },
      ],
      incoming: [{ id: 'c', title: 'C', type: 'client of' }],
    });
  });
});

describe('pinchDepthStep()', () => {
  it('keeps normal zooming free of depth changes', () => {
    for (const zoom of [0.8, 1, 1.9, 2.4]) expect(pinchDepthStep(zoom, 1)).toBe(0);
    // A large graph is first shown small; zooming in to read it must not change the depth.
    expect(pinchDepthStep(1.8, 0.2)).toBe(0);
  });

  it('pinching out past the overview goes one level deeper, far in one level back', () => {
    expect(pinchDepthStep(0.5, 1)).toBe(1);
    expect(pinchDepthStep(3, 1)).toBe(-1);
    expect(pinchDepthStep(2.1, 0.2)).toBe(-1);
  });
});
