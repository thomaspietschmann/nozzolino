import { useMemo } from 'react';
import type { ReactNode } from 'react';
import { relationshipsOf } from '@notes-app/graph';
import type { Relationship } from '@notes-app/graph';
import type { NoteRecord } from '@notes-app/common';

interface GraphRelationsPanelProps {
  notes: NoteRecord[];
  noteId: string;
  /** Centre the graph on another note of the list. */
  onFocus: (id: string) => void;
  onOpen: () => void;
  onClose: () => void;
  /** The text of the note. */
  children: ReactNode;
}

/** The clicked graph node: its relationships in both directions and the note itself. */
export function GraphRelationsPanel({ notes, noteId, onFocus, onOpen, onClose, children }: GraphRelationsPanelProps) {
  const { outgoing, incoming } = useMemo(() => relationshipsOf(notes, noteId), [notes, noteId]);
  const note = notes.find((n) => n.id === noteId);
  if (!note) return null;

  const list = (title: string, testId: string, items: Relationship[]) => (
    <section data-testid={testId}>
      <h4 className="text-zinc-400 dark:text-zinc-500 text-xs mb-1">
        {title} ({items.length})
      </h4>
      {items.map((item, i) => (
        <button
          key={i}
          disabled={item.id === null}
          onClick={() => item.id !== null && onFocus(item.id)}
          className="block w-full text-left py-1 text-xs text-zinc-700 dark:text-zinc-300 enabled:hover:text-zinc-900 dark:enabled:hover:text-white"
        >
          {item.title}
          {item.type && <span className="text-zinc-500 ml-1">({item.type})</span>}
          {item.id === null && <span className="text-zinc-500 ml-1">– not created</span>}
        </button>
      ))}
    </section>
  );

  return (
    <aside
      data-testid="graph-relations"
      className="shrink-0 h-1/2 md:h-auto md:w-96 overflow-y-auto border-t md:border-t-0 md:border-l border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950 p-3 space-y-3"
    >
      <div className="flex items-start gap-2">
        <h3 className="flex-1 text-sm font-semibold break-words">
          {note.emoji && <span className="mr-1">{note.emoji}</span>}
          {note.title}
        </h3>
        <button
          onClick={onOpen}
          className="px-2 py-0.5 text-xs rounded-sm border border-zinc-300 dark:border-zinc-700 shrink-0"
        >
          Open note
        </button>
        <button aria-label="Close relationships" onClick={onClose} className="text-xs text-zinc-500 px-1">
          ✕
        </button>
      </div>
      {list('Links to', 'graph-outgoing', outgoing)}
      {list('Referenced by', 'graph-incoming', incoming)}
      <div data-testid="graph-note" className="-mx-3 border-t border-zinc-200 dark:border-zinc-800">
        {children}
      </div>
    </aside>
  );
}
