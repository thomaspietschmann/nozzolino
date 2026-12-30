import { useState, useRef, useEffect } from 'react';
import { useStore, errorMessage } from '../store.js';
import { AddRelationshipButton } from './AddRelationshipDialog.js';
import { focusActiveEditor, insertTableInActiveEditor } from '../activeEditor.js';
import { AttachButton } from './AttachButton.js';
import { EmojiPicker } from './EmojiPicker.js';

interface NoteHeaderProps {
  noteId: string;
}

export function NoteHeader({ noteId }: NoteHeaderProps) {
  const note = useStore((s) => s.notes.find((n) => n.id === noteId));
  const { renameNote, isDirty, graphOpen, toggleGraph, titleFocusNoteId, clearTitleFocus } = useStore();
  const [clicked, setEditing] = useState(false);
  // A new note starts with its title.
  const editing = clicked || titleFocusNoteId === noteId;
  const cancelled = useRef(false);
  const [title, setTitle] = useState(note?.title ?? '');
  const [renameError, setRenameError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  // Follow another note, or a new title of this one.
  const [shownTitle, setShownTitle] = useState(note?.title);
  if (note?.title !== shownTitle) {
    setShownTitle(note?.title);
    setTitle(note?.title ?? '');
  }

  useEffect(() => {
    if (!editing) return;
    inputRef.current?.focus();
    inputRef.current?.select();
  }, [editing]);

  /** Leaves the title, which commits it, and continues in the text. */
  const leaveTitle = () => {
    inputRef.current?.blur();
    focusActiveEditor();
  };

  const commit = async () => {
    setEditing(false);
    clearTitleFocus();
    setRenameError(null);
    const trimmed = cancelled.current ? '' : title.trim();
    cancelled.current = false;
    if (!trimmed || trimmed === note?.title) {
      setTitle(note?.title ?? '');
      return;
    }
    try {
      await renameNote(noteId, trimmed);
    } catch (err) {
      setTitle(note?.title ?? '');
      setRenameError(errorMessage(err));
    }
  };

  if (!note) return null;

  return (
    <div className="flex items-center gap-2 px-4 md:px-8 pt-3 pb-1.5 border-b border-zinc-200 dark:border-zinc-800">
      <EmojiPicker noteId={noteId} className="text-2xl" />
      {editing ? (
        <input
          ref={inputRef}
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          onBlur={() => void commit()}
          onKeyDown={(e) => {
            if (e.key !== 'Enter' && e.key !== 'Escape') return;
            e.preventDefault();
            cancelled.current = e.key === 'Escape';
            leaveTitle();
          }}
          aria-label="Note title"
          className="flex-1 min-w-0 text-2xl font-bold bg-transparent text-zinc-900 dark:text-zinc-100 outline-hidden border-b border-accent"
        />
      ) : (
        <h1
          className="flex-1 text-2xl font-bold text-zinc-900 dark:text-zinc-100 cursor-text hover:text-zinc-700 dark:hover:text-white transition-colors"
          onClick={() => setEditing(true)}
        >
          {note.title}
        </h1>
      )}
      {renameError && (
        <span role="alert" data-testid="rename-error" className="text-xs text-rose-500 shrink-0">
          {renameError}
        </span>
      )}
      {isDirty && (
        <span className="text-xs text-zinc-400 dark:text-zinc-500 shrink-0">unsaved</span>
      )}
      {!graphOpen && <AddRelationshipButton />}
      {!graphOpen && (
        <button
          title="Insert table"
          aria-label="Insert table"
          // Keep the cursor in the editor: the table goes there.
          onMouseDown={(e) => e.preventDefault()}
          onClick={insertTableInActiveEditor}
          className="p-1.5 rounded-sm transition-colors text-sm leading-none shrink-0 hover:bg-zinc-100 dark:hover:bg-zinc-800 text-zinc-400 dark:text-zinc-500 hover:text-zinc-600 dark:hover:text-zinc-300"
        >
          ▦
        </button>
      )}
      {!graphOpen && <AttachButton />}
      <button
        title={graphOpen ? 'Show editor (Ctrl+G)' : 'Show graph (Ctrl+G)'}
        onClick={() => void toggleGraph()}
        className={`p-1.5 rounded-sm transition-colors text-sm leading-none shrink-0 ${
          graphOpen
            ? 'bg-accent/20 text-zinc-900 dark:text-white border border-accent'
            : 'hover:bg-zinc-100 dark:hover:bg-zinc-800 text-zinc-400 dark:text-zinc-500 hover:text-zinc-600 dark:hover:text-zinc-300'
        }`}
      >
        ⬡
      </button>
    </div>
  );
}
