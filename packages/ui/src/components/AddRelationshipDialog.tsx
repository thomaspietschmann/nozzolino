import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent, RefObject } from 'react';
import { create } from 'zustand';
import { isLinkable } from '@notes-app/editor';
import { getSelectedText, insertLinkInActiveEditor } from '../activeEditor.js';
import { createLinkedNote, findNote, getRelationshipTypes, matchTexts, suggestNotes } from '../links.js';
import { useBack } from '../back.js';
import { useStore } from '../store.js';

const useDialog = create<{ open: boolean }>(() => ({ open: false }));

/** Asks for a note and a relationship type and links them at the cursor of the open note. */
export function openRelationshipDialog(): void {
  useDialog.setState({ open: true });
}

export function AddRelationshipButton() {
  return (
    <button
      title="Add relationship"
      aria-label="Add relationship"
      // Keep the cursor in the editor: the link goes there.
      onMouseDown={(e) => e.preventDefault()}
      onClick={openRelationshipDialog}
      className="p-1.5 rounded-sm transition-colors text-sm leading-none shrink-0 hover:bg-zinc-100 dark:hover:bg-zinc-800 text-zinc-400 dark:text-zinc-500 hover:text-zinc-600 dark:hover:text-zinc-300"
    >
      ⇄
    </button>
  );
}

export function AddRelationshipDialog() {
  const open = useDialog((s) => s.open);
  const activeNoteId = useStore((s) => s.activeNoteId);
  const graphOpen = useStore((s) => s.graphOpen);
  const available = activeNoteId !== null && !graphOpen;

  // The link belongs into the note the dialog was opened for.
  useEffect(() => {
    if (!available) useDialog.setState({ open: false });
  }, [available]);

  return open && available ? <Dialog /> : null;
}

function Dialog() {
  const notes = useStore((s) => s.notes);
  const [title, setTitle] = useState(getSelectedText);
  const [type, setType] = useState('');
  const [error, setError] = useState<string | null>(null);
  const titleRef = useRef<HTMLInputElement>(null);
  const typeRef = useRef<HTMLInputElement>(null);
  const types = useMemo(() => getRelationshipTypes(notes), [notes]);

  // Deferred: the click that opened the dialog still moves the focus.
  useEffect(() => {
    const timer = setTimeout(() => titleRef.current?.focus(), 0);
    return () => clearTimeout(timer);
  }, []);

  const close = () => useDialog.setState({ open: false });
  useBack(true, close);
  const target = findNote(notes, title.trim());
  const name = target?.title ?? title.trim();
  const isMissing = name !== '' && !target;

  const insert = () => {
    const relationshipType = type.trim() || null;
    if (!isLinkable(name, relationshipType)) {
      setError('Brackets and pipes are not possible in a link.');
    } else if (!insertLinkInActiveEditor(name, relationshipType)) {
      setError('A link is not possible at the cursor, e.g. inside code.');
    } else {
      close();
      if (isMissing) void createLinkedNote(name);
    }
  };

  return (
    <>
      <div className="fixed inset-0 z-40 bg-black/50" onClick={close} />
      <form
        role="dialog"
        aria-modal="true"
        aria-label="Add relationship"
        className="fixed z-50 top-[15vh] left-1/2 -translate-x-1/2 w-[calc(100vw-1rem)] max-w-md max-h-[80vh] overflow-y-auto p-4 flex flex-col gap-3 bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-700 rounded-xl shadow-2xl text-sm"
        onSubmit={(e) => {
          e.preventDefault();
          if (name) insert();
        }}
        onKeyDown={(e) => {
          if (e.key === 'Escape') close();
        }}
      >
        <Field
          label="Note"
          value={title}
          onChange={setTitle}
          inputRef={titleRef}
          suggestions={suggestNotes(notes, title).map((s) => s.title)}
          onAccept={() => typeRef.current?.focus()}
        />
        <Field
          label="Relationship type (optional)"
          value={type}
          onChange={setType}
          inputRef={typeRef}
          suggestions={matchTexts(types, type, (t) => t).slice(0, 8)}
        />
        {isMissing && (
          <p role="status" className="text-red-500 dark:text-red-400">
            No note called “{name}”. It will be created.
          </p>
        )}
        {error && (
          <p role="alert" className="text-red-500 dark:text-red-400">
            {error}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <button
            type="button"
            onClick={close}
            className="px-3 py-1.5 rounded-sm text-zinc-500 dark:text-zinc-400 hover:bg-zinc-100 dark:hover:bg-zinc-800"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={!name}
            className="px-3 py-1.5 rounded-sm bg-accent text-white disabled:opacity-40"
          >
            {isMissing ? 'Create note and insert link' : 'Insert link'}
          </button>
        </div>
      </form>
    </>
  );
}

interface FieldProps {
  label: string;
  value: string;
  onChange: (value: string) => void;
  inputRef: RefObject<HTMLInputElement | null>;
  suggestions: string[];
  /** Called when a suggestion was taken over. */
  onAccept?: () => void;
}

/**
 * Text field with suggestions. Enter takes the highlighted one: the best match as soon as
 * something was typed. Arrow up from there goes back to the text as typed.
 */
function Field({ label, value, onChange, inputRef, suggestions, onAccept }: FieldProps) {
  const [focused, setFocused] = useState(false);
  const [selected, setSelected] = useState(value ? 0 : -1);
  const id = useId();
  const isShown = focused && suggestions.length > 0 && !suggestions.includes(value);

  const accept = (suggestion: string) => {
    onChange(suggestion);
    setSelected(-1);
    onAccept?.();
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (!isShown) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const step = e.key === 'ArrowDown' ? 1 : -1;
      setSelected((i) => Math.max(-1, Math.min(i + step, suggestions.length - 1)));
    } else if (e.key === 'Enter' && suggestions[selected] !== undefined) {
      e.preventDefault();
      accept(suggestions[selected]);
    }
  };

  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-zinc-500 dark:text-zinc-400">
        {label}
      </label>
      <input
        id={id}
        autoComplete="off"
        ref={inputRef}
        value={value}
        onChange={(e) => {
          onChange(e.target.value);
          setSelected(e.target.value.trim() ? 0 : -1);
        }}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        onKeyDown={onKeyDown}
        className="px-2 py-1.5 rounded-sm border border-zinc-300 dark:border-zinc-700 bg-transparent text-zinc-900 dark:text-zinc-100 outline-hidden focus:border-accent"
      />
      {isShown && (
        <ul className="max-h-40 overflow-y-auto rounded-sm border border-zinc-200 dark:border-zinc-700">
          {suggestions.map((suggestion, i) => (
            <li
              key={suggestion}
              // Before the blur, which hides the list.
              onMouseDown={(e) => {
                e.preventDefault();
                accept(suggestion);
              }}
              className={`px-2 py-1 cursor-pointer text-zinc-700 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800 ${
                i === selected ? 'bg-accent/20' : ''
              }`}
            >
              {suggestion}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
