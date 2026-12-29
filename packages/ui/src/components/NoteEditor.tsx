import { useEffect, useRef, useCallback, useMemo } from 'react';
import { EditorView, TextSelection, createEditorState, toMarkdown } from '@notes-app/editor';
import type { CreateEditorStateOptions, SaveImageFn } from '@notes-app/editor';
import { AUTOSAVE_DEBOUNCE_MS } from '@notes-app/common';
import { useStore } from '../store.js';
import { ipc } from '../ipc.js';

interface NoteEditorProps {
  content: string;
  noteId: string;
}

export function NoteEditor({ content, noteId }: NoteEditorProps) {
  const mountRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // AppShell keys this component per opened note, so an instance only ever holds
  // one note; the ref merely follows a changed id of that same note.
  const noteIdRef = useRef(noteId);
  noteIdRef.current = noteId;
  // The save currently running, so overlapping flushes do not write the same text twice.
  const runningSave = useRef<{ doc: unknown; done: Promise<void> } | null>(null);
  // Stable ref holding the current editor options for use in the external-update
  // effect (V2 fix: ensures all plugins are reused, not just content).
  const optsRef = useRef<CreateEditorStateOptions>({});

  const {
    saveNote,
    setDirty,
    notes,
    createNote,
    selectNote,
    relationshipTypes,
    registerEditorFlush,
    pendingScrollTerm,
    setPendingScrollTerm,
    contentRevision,
    reportSaveError,
  } = useStore();
  const appliedRevision = useRef(contentRevision);

  const cancelTimer = useCallback(() => {
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = null;
  }, []);

  /** Saves the live document to this editor's own note, whichever note is active. */
  const flush = useCallback((): Promise<void> => {
    cancelTimer();
    const view = viewRef.current;
    if (!view) return Promise.resolve();
    const { doc } = view.state;
    if (runningSave.current?.doc === doc) return runningSave.current.done;

    let markdown: string;
    try {
      markdown = toMarkdown(doc);
    } catch (err) {
      reportSaveError(err);
      return Promise.resolve();
    }
    const save = {
      doc,
      done: saveNote(markdown, noteIdRef.current).then(() => {
        if (runningSave.current === save) runningSave.current = null;
      }),
    };
    runningSave.current = save;
    return save.done;
  }, [cancelTimer, saveNote, reportSaveError]);

  const saveImage: SaveImageFn = useCallback(
    async (blob: Blob, ext: string) => {
      const activePath = notes.find((n) => n.id === noteId)?.path ?? '';
      return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => {
          const base64 = (reader.result as string).split(',')[1] ?? '';
          ipc.saveImage(base64, ext, activePath).then(resolve).catch(reject);
        };
        reader.onerror = reject;
        reader.readAsDataURL(blob);
      });
    },
    [notes, noteId]
  );

  const getSuggestions = useCallback(
    (query: string) => {
      const lower = query.toLowerCase();
      return notes
        .filter((n) => n.title.toLowerCase().includes(lower))
        .slice(0, 8)
        .map((n) => ({ title: n.title, emoji: n.emoji }));
    },
    [notes]
  );

  const isResolved = useCallback(
    (title: string) => notes.some((n) => n.title.toLowerCase() === title.toLowerCase()),
    [notes]
  );

  const getTypeSuggestions = useCallback(
    (query: string) => {
      const lower = query.toLowerCase();
      return relationshipTypes.filter((t) => t.toLowerCase().includes(lower));
    },
    [relationshipTypes]
  );

  const onCreateNote = useCallback(
    (title: string) => void createNote(title),
    [createNote]
  );

  const onNavigate = useCallback(
    (title: string) => {
      const target = notes.find((n) => n.title.toLowerCase() === title.toLowerCase());
      if (target) void selectNote(target.id);
    },
    [notes, selectNote]
  );

  // Keep optsRef current so the external-update effect always has all plugins (V2 fix).
  const opts = useMemo<CreateEditorStateOptions>(
    () => ({ saveImage, getSuggestions, getTypeSuggestions, isResolved, onCreateNote, onNavigate }),
    [saveImage, getSuggestions, getTypeSuggestions, isResolved, onCreateNote, onNavigate]
  );
  optsRef.current = opts;

  // Register an imperative flush handle so the store can save the live document
  // before it switches notes, opens the graph, patches frontmatter, etc.
  useEffect(() => {
    registerEditorFlush(flush);
    return () => {
      registerEditorFlush(null);
    };
  }, [flush, registerEditorFlush]);

  // Create the view on mount, destroy it on unmount
  useEffect(() => {
    if (!mountRef.current) return;

    viewRef.current?.destroy();

    const state = createEditorState({ content, ...optsRef.current });

    const view = new EditorView(mountRef.current, {
      state,
      dispatchTransaction(tr) {
        const newState = view.state.apply(tr);
        view.updateState(newState);

        if (tr.docChanged) {
          setDirty(true);
          cancelTimer();
          saveTimer.current = setTimeout(() => void flush(), AUTOSAVE_DEBOUNCE_MS);
        }
      },
    });

    viewRef.current = view;
    view.focus();

    // Position cursor at the start of the body content (the block after the
    // title heading) so typing begins below the title rather than inside it.
    {
      const { doc } = view.state;
      if (doc.childCount >= 2 && doc.child(0).type.name === 'heading') {
        const bodyStart = doc.child(0).nodeSize + 1;
        try {
          const sel = TextSelection.create(doc, bodyStart);
          view.dispatch(view.state.tr.setSelection(sel));
        } catch {
          // fallback: keep default focus position
        }
      }
    }

    // Scroll to first search match if we arrived here via the command palette
    if (pendingScrollTerm) {
      scrollToTerm(view, pendingScrollTerm);
      setPendingScrollTerm(null);
    }

    return () => {
      cancelTimer();
      // The store flushes before it closes a note. This catches any other unmount;
      // a deleted or discarded note is no longer dirty and must not be written back.
      const { isDirty, activeNoteId } = useStore.getState();
      if (isDirty && activeNoteId === noteIdRef.current) void flush();
      view.destroy();
      viewRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- mount only; AppShell keys the component per note
  }, []);

  // Update content if it changes from outside (e.g. watcher reload), signalled by
  // contentRevision. `content` alone also changes after the editor's own saves,
  // which must not reset the editor to the older saved text.
  // V2 fix: rebuild with the full plugin set so autocomplete/image/validation
  // are preserved, and try to keep the cursor position.
  useEffect(() => {
    if (appliedRevision.current === contentRevision) return;
    appliedRevision.current = contentRevision;
    const view = viewRef.current;
    if (!view) return;
    cancelTimer();
    try {
      if (toMarkdown(view.state.doc) === content) return;
    } catch {
      // The current document cannot be serialized — replace it.
    }

    const prevAnchor = view.state.selection.anchor;
    const newState = createEditorState({ content, ...optsRef.current });
    // Remap selection — clamp to new doc size to avoid out-of-range errors
    try {
      const safeAnchor = Math.min(prevAnchor, newState.doc.content.size);
      const sel = TextSelection.create(newState.doc, safeAnchor);
      view.updateState(newState.apply(newState.tr.setSelection(sel)));
    } catch {
      view.updateState(newState);
    }
  }, [content, contentRevision, cancelTimer]);

  return (
    <div
      ref={mountRef}
      className="prose-editor flex-1 px-12 py-8 text-zinc-900 dark:text-zinc-100 overflow-y-auto"
    />
  );
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

/** Scroll the view to the first text occurrence of `term` using PM doc walk. */
function scrollToTerm(view: EditorView, term: string): void {
  const termLower = term.toLowerCase();
  let found: { from: number; to: number } | null = null;

  view.state.doc.descendants((node, pos) => {
    if (found) return false;
    if (node.isText && node.text) {
      const idx = node.text.toLowerCase().indexOf(termLower);
      if (idx !== -1) {
        found = { from: pos + idx, to: pos + idx + term.length };
        return false;
      }
    }
    return undefined;
  });

  if (!found) return;
  const { from, to } = found;
  try {
    const sel = TextSelection.create(view.state.doc, from, to);
    view.dispatch(view.state.tr.setSelection(sel).scrollIntoView());
    view.focus();
  } catch {
    // Position out of range — skip scroll
  }
}
