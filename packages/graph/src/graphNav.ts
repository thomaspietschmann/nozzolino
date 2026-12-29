import type { NoteRecord } from '@notes-app/common';
import type { GraphElement } from './buildGraph.js';

/**
 * Order-independent fingerprint of what the graph draws. Equal signatures mean
 * the view does not have to be laid out again.
 */
export function elementsSignature(elements: GraphElement[]): string {
  return elements
    .map((e) => JSON.stringify([e.group, e.data]))
    .sort()
    .join('\n');
}

export interface Relationship {
  /** Id of the other note, or null for a link to a note that does not exist. */
  id: string | null;
  title: string;
  type: string | null;
}

/** Links defined in the note and links of other notes pointing to it. */
export function relationshipsOf(
  notes: NoteRecord[],
  noteId: string
): { outgoing: Relationship[]; incoming: Relationship[] } {
  // Same title resolution as buildElements
  const byTitle = new Map(notes.map((n) => [n.title.toLowerCase(), n]));
  const outgoing: Relationship[] = [];
  const incoming: Relationship[] = [];
  for (const note of notes) {
    for (const { targetTitle, relationshipType } of note.outlinks) {
      const target = byTitle.get(targetTitle.toLowerCase());
      if (note.id === noteId) {
        outgoing.push({ id: target?.id ?? null, title: target?.title ?? targetTitle, type: relationshipType });
      }
      if (target?.id === noteId) {
        incoming.push({ id: note.id, title: note.title, type: relationshipType });
      }
    }
  }
  return { outgoing, incoming };
}

/**
 * Depth change for a finished pinch gesture. `overviewZoom` is the zoom at which
 * the graph was first shown; everything between the two limits is plain zooming.
 * Pinching out well past the overview reveals one more level, pinching in far
 * beyond any useful reading size removes one.
 */
export function pinchDepthStep(zoom: number, overviewZoom: number): -1 | 0 | 1 {
  if (zoom < overviewZoom * 0.7) return 1;
  if (zoom > Math.max(overviewZoom * 2.5, 2)) return -1;
  return 0;
}
