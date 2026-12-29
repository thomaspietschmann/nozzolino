import { isLinkable } from '@notes-app/editor';
import type { WikilinkSuggestion } from '@notes-app/editor';
import type { NoteRecord } from '@notes-app/common';
import { retitleLinksInActiveEditor } from './activeEditor.js';
import { errorMessage, useStore } from './store.js';

/** Items containing `query`: exact matches first, then those that start with it. */
export function matchTexts<T>(items: readonly T[], query: string, textOf: (item: T) => string): T[] {
  const lower = query.trim().toLowerCase();
  const rank = (item: T) => {
    const text = textOf(item).toLowerCase();
    return text === lower ? 0 : text.startsWith(lower) ? 1 : text.includes(lower) ? 2 : 3;
  };
  return items
    .map((item) => ({ item, rank: rank(item) }))
    .filter((match) => match.rank < 3)
    .sort((a, b) => a.rank - b.rank)
    .map((match) => match.item);
}

/** Notes to offer as link targets. */
export function suggestNotes(notes: readonly NoteRecord[], query: string): WikilinkSuggestion[] {
  const linkable = notes.filter((note) => isLinkable(note.title));
  return matchTexts(linkable, query, (note) => note.title)
    .slice(0, 8)
    .map(({ title, emoji }) => ({ title, emoji }));
}

/** Distinct relationship types used in the vault, in alphabetical order. */
export function getRelationshipTypes(notes: readonly NoteRecord[]): string[] {
  const types = notes.flatMap((note) => note.outlinks.map((link) => link.relationshipType));
  return [...new Set(types)].filter((type) => type !== null).sort();
}

export function findNote(notes: readonly NoteRecord[], title: string): NoteRecord | undefined {
  return (
    notes.find((note) => note.title === title) ??
    notes.find((note) => note.title.toLowerCase() === title.toLowerCase())
  );
}

const running = new Map<string, Promise<NoteRecord | null>>();

/**
 * Creates the missing target of a link in the open note. That note stays open by default, and
 * its links follow if the file had to get another name.
 */
export async function createLinkedNote(
  title: string,
  { open = false } = {}
): Promise<NoteRecord | null> {
  const { notes, createNote, selectNote } = useStore.getState();
  // A second click must not create "Title 2".
  let creation = running.get(title);
  if (!creation) {
    const existing = findNote(notes, title);
    creation = existing ? Promise.resolve(existing) : createNote(title, { open: false });
    running.set(title, creation);
  }
  try {
    const record = await creation;
    if (!record) return null;
    if (record.title.toLowerCase() !== title.toLowerCase()) {
      retitleLinksInActiveEditor(title, record.title);
    }
    if (open) await selectNote(record.id);
    return record;
  } catch (err) {
    const text = `Could not create “${title}”: ${errorMessage(err)}`;
    useStore.getState().setNotice({ text, isError: true });
    return null;
  } finally {
    running.delete(title);
  }
}
