import { useEffect, useRef, useCallback, useMemo } from 'react';
import {
  EditorView,
  TextSelection,
  createEditorState,
  refreshWikilinks,
  toMarkdown,
} from '@notes-app/editor';
import type { CreateEditorStateOptions, SaveImageFn } from '@notes-app/editor';
import { AUTOSAVE_DEBOUNCE_MS, base64ToBytes, resolveLinkTarget } from '@notes-app/common';
import { useStore } from '../store.js';
import { ipc } from '../ipc.js';
import { setActiveEditor } from '../activeEditor.js';

interface NoteEditorProps {
  content: string;
  noteId: string;
}

type EditorCallbacks = Required<Omit<CreateEditorStateOptions, 'content'>>;

export function NoteEditor({ content, noteId }: NoteEditorProps) {
  const mountRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Always holds the callbacks of the latest render; editor plugins reach them
  // through the stable wrappers in editorOptions.
  const optsRef = useRef<EditorCallbacks | null>(null);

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
  } = useStore();

  const handleSave = useCallback(
    (markdown: string) => {
      void saveNote(markdown);
    },
    [saveNote]
  );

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

  const notePath = notes.find((n) => n.id === noteId)?.path ?? '';

  const resolveImageSrc = useCallback(
    async (src: string) => {
      const image = await ipc.readImage(notePath, src);
      if (!image) return null;
      const bytes = base64ToBytes(image.base64) as BlobPart;
      return URL.createObjectURL(new Blob([bytes], { type: image.mime }));
    },
    [notePath]
  );

  const openLink = useCallback(
    (href: string) => {
      const target = resolveLinkTarget(notePath, href);
      const note = target.kind === 'vault' ? notes.find((n) => n.path === target.path) : undefined;
      if (note) void selectNote(note.id);
      else ipc.openLink(notePath, href).catch(console.error);
    },
    [notes, notePath, selectNote]
  );

  const linkForFile = useCallback((file: File) => ipc.linkForFile(notePath, file), [notePath]);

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

  optsRef.current = {
    saveImage,
    resolveImageSrc,
    openLink,
    linkForFile,
    getSuggestions,
    getTypeSuggestions,
    isResolved,
    onCreateNote,
    onNavigate,
  };
  const editorOptions = useMemo<EditorCallbacks>(() => {
    const current = () => optsRef.current!;
    return {
      saveImage: (...args) => current().saveImage(...args),
      resolveImageSrc: (...args) => current().resolveImageSrc(...args),
      openLink: (...args) => current().openLink(...args),
      linkForFile: (...args) => current().linkForFile(...args),
      getSuggestions: (...args) => current().getSuggestions(...args),
      getTypeSuggestions: (...args) => current().getTypeSuggestions(...args),
      isResolved: (...args) => current().isResolved(...args),
      onCreateNote: (...args) => current().onCreateNote(...args),
      onNavigate: (...args) => current().onNavigate(...args),
    };
  }, []);

  // Links to notes that appeared, vanished or were renamed change their style.
  useEffect(() => {
    if (viewRef.current) refreshWikilinks(viewRef.current);
  }, [notes]);

  // Register an imperative flush handle so store.setTags can ensure the disk
  // body is up to date before patching frontmatter (V1 fix).
  useEffect(() => {
    const flush = async () => {
      const view = viewRef.current;
      if (!view) return;
      if (saveTimer.current) {
        clearTimeout(saveTimer.current);
        saveTimer.current = null;
      }
      const markdown = toMarkdown(view.state.doc);
      await saveNote(markdown);
    };
    registerEditorFlush(flush);
    return () => {
      registerEditorFlush(null);
    };
  }, [saveNote, registerEditorFlush]);

  // Create or destroy the view when the note changes
  useEffect(() => {
    if (!mountRef.current) return;

    viewRef.current?.destroy();

    const state = createEditorState({ content, ...editorOptions });

    const view = new EditorView(mountRef.current, {
      state,
      dispatchTransaction(tr) {
        const newState = view.state.apply(tr);
        view.updateState(newState);

        if (tr.docChanged) {
          setDirty(true);
          if (saveTimer.current) clearTimeout(saveTimer.current);
          saveTimer.current = setTimeout(() => {
            const markdown = toMarkdown(newState.doc);
            handleSave(markdown);
          }, AUTOSAVE_DEBOUNCE_MS);
        }
      },
    });

    viewRef.current = view;
    setActiveEditor(view);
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
      if (saveTimer.current) clearTimeout(saveTimer.current);
      setActiveEditor(null);
      view.destroy();
      viewRef.current = null;
    };
    // noteId triggers full re-mount; other deps (handleSave, opts, pendingScrollTerm)
    // are intentionally omitted — they are read via refs at call time.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- remount keyed on noteId only
  }, [noteId]);

  // Update content if it changes from outside (e.g. watcher reload).
  // V2 fix: rebuild with the full plugin set so autocomplete/image/validation
  // are preserved, and try to keep the cursor position.
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const current = toMarkdown(view.state.doc);
    if (current === content) return;

    const prevAnchor = view.state.selection.anchor;
    const newState = createEditorState({ content, ...editorOptions });
    // Remap selection — clamp to new doc size to avoid out-of-range errors
    try {
      const safeAnchor = Math.min(prevAnchor, newState.doc.content.size);
      const sel = TextSelection.create(newState.doc, safeAnchor);
      view.updateState(newState.apply(newState.tr.setSelection(sel)));
    } catch {
      view.updateState(newState);
    }
  }, [content, editorOptions]);

  return (
    <div
      ref={mountRef}
      className="prose-editor relative flex-1 px-12 py-8 text-zinc-900 dark:text-zinc-100 overflow-y-auto"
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
