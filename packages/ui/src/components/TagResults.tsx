import { matchTags } from '@notes-app/search';
import type { NoteRecord } from '@notes-app/common';

const MAX_TAGS = 5;
const MAX_NOTES_PER_TAG = 6;

/** A matching tag, or (with `note`) one of the notes carrying it. */
export interface TagEntry {
  key: string;
  tag: string;
  count: number;
  note?: NoteRecord;
}

/** Palette rows for the tags matching `query`; `exact` when the query names a tag. */
export function tagEntriesFor(notes: NoteRecord[], query: string): { entries: TagEntry[]; exact: boolean } {
  const matches = matchTags(notes, query).slice(0, MAX_TAGS);
  const name = query.trim().toLowerCase();
  return {
    exact: matches.length > 0 && (name.startsWith('#') || matches[0]!.tag.toLowerCase() === name),
    entries: matches.flatMap(({ tag, notes: tagged }) => [
      { key: `tag:${tag}`, tag, count: tagged.length },
      ...tagged
        .slice(0, MAX_NOTES_PER_TAG)
        .map((note) => ({ key: `tag:${tag}:${note.id}`, tag, count: tagged.length, note })),
    ]),
  };
}

export function TagResultRow({ entry, selected, onRun, onHover }: {
  entry: TagEntry;
  selected: boolean;
  onRun: () => void;
  onHover: () => void;
}) {
  return (
    <button
      className={`w-full text-left py-1.5 pr-4 flex items-center gap-2 text-sm transition-colors ${
        entry.note ? 'pl-8' : 'pl-4'
      } ${selected ? 'bg-zinc-100 dark:bg-zinc-800' : 'hover:bg-zinc-100/50 dark:hover:bg-zinc-800/50'}`}
      onMouseDown={onRun}
      onMouseEnter={onHover}
    >
      {entry.note ? (
        <>
          {entry.note.emoji && <span className="shrink-0">{entry.note.emoji}</span>}
          <span className="text-zinc-900 dark:text-zinc-100 truncate">{entry.note.title}</span>
        </>
      ) : (
        <>
          <span className="font-medium text-accent">#{entry.tag}</span>
          <span className="text-xs text-zinc-400 dark:text-zinc-500">
            {entry.count} {entry.count === 1 ? 'note' : 'notes'}
          </span>
        </>
      )}
    </button>
  );
}
