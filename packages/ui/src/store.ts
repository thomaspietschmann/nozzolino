import { create } from 'zustand';
import type { NoteRecord, AccentPresetKey, ConflictRecord, NoteRename, RelinkOptions } from '@notes-app/common';
import {
  ACCENT_PRESETS,
  DEFAULT_ACCENT,
  SEARCH_DEBOUNCE_MS,
  parseFrontmatter,
  attachmentDir,
  posixBasename,
  relinkAfterRename,
} from '@notes-app/common';
import { search, filterByTags } from '@notes-app/search';
import type { SearchIndex } from '@notes-app/search';
import { buildIndexAsync } from './search/buildIndexAsync.js';
import type { SearchResult } from '@notes-app/common';
import { ipc } from './ipc.js';
import type { RenameResult } from './ipc.js';
import { createSyncSlice, syncStateForVault } from './syncSlice.js';
import type { SyncSlice } from './syncSlice.js';
import { getMergeDraft, setMergeDraft } from './mergeDrafts.js';

// ─── Types ────────────────────────────────────────────────────────────────────

export interface AppState extends SyncSlice {
  // Vault
  vaultRoot: string | null;
  /** While a vault is being opened. Nothing of the previous one is shown or saved then. */
  vaultOpening: boolean;
  /** Why the last attempt to open a vault failed. */
  vaultError: string | null;
  notes: NoteRecord[];
  activeNoteId: string | null;
  activeNoteContent: string | null;
  /**
   * Body of the open note's file as last read or written here; null if unknown. Saves are
   * based on it, so a version this window has not seen yet is never overwritten.
   */
  diskBody: string | null;
  isDirty: boolean;
  /** Message of the last failed save; cleared by the next successful one. */
  saveError: string | null;
  /**
   * Bumped whenever content is pushed INTO the editor (note opened, external
   * reload, conflict resolved) — never by the editor's own saves.
   */
  contentRevision: number;
  /** The new note whose title should be typed now. */
  titleFocusNoteId: string | null;
  /** Changes when a different note is opened; keys the NoteEditor instance. */
  editorSession: number;

  // UI
  sidebarOpen: boolean;
  theme: 'dark' | 'light';
  accent: AccentPresetKey;
  showFrontmatterPanel: boolean;

  // Search / palette
  searchOpen: boolean;
  searchQuery: string;
  selectedTags: string[];
  /**
   * After navigating to a note via search, this holds the query term so
   * NoteEditor can scroll to the first match after remounting.
   */
  pendingScrollTerm: string | null;

  // Graph
  graphOpen: boolean;

  // Help overlay
  helpOpen: boolean;

  // Actions — vault / notes
  /** Never rejects: a failure is in vaultError, and the previous vault stays open. */
  openVault: (path: string) => Promise<void>;
  selectNote: (id: string) => Promise<void>;
  /**
   * Saves `content` to the note `noteId` (default: the active note), whichever
   * note is active by then. Never rejects; false means the save failed (see saveError).
   */
  saveNote: (content: string, noteId?: string | null) => Promise<boolean>;
  /** Reports a save that failed before reaching disk (e.g. a serializer error). */
  reportSaveError: (error: unknown) => void;
  /** Saves pending editor changes and waits for running saves. False if text is still unsaved. */
  flushPendingEdits: () => Promise<boolean>;
  /** Drops unsaved changes of the active note and reloads it from disk. */
  discardPendingEdits: () => Promise<void>;
  exportVault: () => Promise<string | null>;
  /**
   * Creates a note in the folder `dir` (default: the vault root) and opens it, unless `open`
   * is false. Without a title it is called "Untitled" and the title is ready to be typed. The
   * record may have another title than the given one, e.g. if a file with that name exists.
   * Null if unsaved text prevented it.
   */
  createNote: (
    title?: string,
    options?: { dir?: string; open?: boolean },
  ) => Promise<NoteRecord | null>;
  renameNote: (id: string, newTitle: string) => Promise<void>;
  /** Moves a note to another folder, '' for the vault root. Rejects if it cannot be moved. */
  moveNote: (id: string, targetDir: string) => Promise<void>;
  /** The title of the new note was typed or left. */
  clearTitleFocus: () => void;
  deleteNote: (id: string) => Promise<void>;
  setDirty: (dirty: boolean) => void;
  setActiveNoteContent: (content: string) => void;
  /** `base` is the file content that the merge started from. Rejects if it is not saved. */
  resolveConflict: (conflict: ConflictRecord, mergedContent: string, base?: string) => Promise<void>;
  setSidebarOpen: (open: boolean) => void;
  toggleSidebar: () => void;
  setTheme: (theme: 'dark' | 'light') => void;
  setAccent: (accent: AccentPresetKey) => void;
  setTags: (noteId: string, tags: string[]) => Promise<void>;
  /** Sets the emoji of a note; null removes it. */
  setEmoji: (noteId: string, emoji: string | null) => Promise<void>;
  toggleFrontmatterPanel: () => void;
  upsertNoteRecord: (record: NoteRecord) => void;
  removeNoteRecord: (relativePath: string) => void;
  /** Reconciles the open note with a version of its file written by someone else (ADR-0010). */
  applyExternalChange: (relativePath: string) => Promise<void>;

  // Actions — graph
  toggleGraph: () => Promise<void>;
  setGraphOpen: (open: boolean) => Promise<void>;

  // Actions — help overlay
  toggleHelp: () => void;
  setHelpOpen: (open: boolean) => void;

  // Actions — search / palette
  toggleSearch: () => void;
  setSearchOpen: (open: boolean) => void;
  setSearchQuery: (query: string) => void;
  toggleSelectedTag: (tag: string) => void;
  clearSearch: () => void;
  setPendingScrollTerm: (term: string | null) => void;
  /** Run a search against the current index. Returns [] when index is not ready. */
  runSearch: (query: string) => SearchResult[];
  /** Return notes matching the selected tag filter (AND logic). */
  getTagFilteredNotes: () => NoteRecord[];

  // Imperative handle — registered by NoteEditor; saves the live document if it has unsaved changes
  registerEditorFlush: (fn: (() => Promise<void>) | null) => void;
  /** Registered by NoteEditor; rewrites the live document in place, unsaved edits included. */
  registerEditorRewrite: (fn: ((rewrite: TextRewrite) => void) | null) => void;
}

type TextRewrite = (markdown: string) => string;

// ─── Module-level search index singleton (not in Zustand — not serializable) ──

let searchIdx: SearchIndex | null = null;
let rebuildTimer: ReturnType<typeof setTimeout> | null = null;
/** Monotonic counter — only the latest async build win. */
let buildGeneration = 0;
/** Imperative flush registered by NoteEditor. */
let editorFlush: (() => Promise<void>) | null = null;
/** Imperative rewrite registered by NoteEditor. */
let editorRewrite: ((rewrite: TextRewrite) => void) | null = null;
/** Finished renames. A save that was queued before one still has the old path and links. */
const renames: NoteRename[] = [];
/** Incremented per edit, so a finished save knows whether newer edits exist. */
let editRevision = 0;
/** Tail of the vault switches. */
let vaultQueue: Promise<void> = Promise.resolve();
/** Incremented per navigation; an overtaken navigation must not apply its result. */
let navigation = 0;
/** Tail of the operation chain per note id — file operations on one note never overlap. */
const noteQueues = new Map<string, Promise<unknown>>();

function enqueue<T>(noteId: string, task: () => Promise<T>): Promise<T> {
  const previous = noteQueues.get(noteId);
  // Start immediately when idle: on pagehide there may be no later tick.
  const run = previous ? previous.then(task, task) : task();
  noteQueues.set(noteId, run);
  // By value: the queue moves along when the note gets another id.
  const cleanup = () => {
    for (const [id, tail] of noteQueues) if (tail === run) noteQueues.delete(id);
  };
  run.then(cleanup, cleanup);
  return run;
}

/** Readable message of an error, without Electron's "Error invoking remote method" prefix. */
export function errorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.replace(/^Error invoking remote method '[^']*': (?:\w*Error: )?/, '');
}

/** State patch for "no note open". */
const CLOSED_NOTE = {
  activeNoteId: null,
  activeNoteContent: null,
  diskBody: null,
  isDirty: false,
  saveError: null,
} as const;

/** State patch that shows `body` in a fresh editor. */
function openedContent(s: AppState, body: string) {
  return {
    activeNoteContent: body,
    diskBody: body,
    isDirty: false,
    saveError: null,
    contentRevision: s.contentRevision + 1,
    editorSession: s.editorSession + 1,
    titleFocusNoteId: null,
    activeConflict: null,
    // Hidden while writing.
    sidebarOpen: false,
  };
}

// ─── Store ────────────────────────────────────────────────────────────────────

const savedTheme = (localStorage.getItem('theme') as 'dark' | 'light' | null) ?? 'dark';
const savedAccent = (localStorage.getItem('accent') as AccentPresetKey | null) ?? DEFAULT_ACCENT;

export const useStore = create<AppState>((set, get, api) => ({
  ...createSyncSlice(set, get, api),

  vaultRoot: null,
  vaultOpening: false,
  vaultError: null,
  notes: [],
  activeNoteId: null,
  activeNoteContent: null,
  diskBody: null,
  isDirty: false,
  saveError: null,
  contentRevision: 0,
  editorSession: 0,
  titleFocusNoteId: null,
  sidebarOpen: false,
  theme: savedTheme,
  accent: savedAccent,
  showFrontmatterPanel: false,

  // Search / palette initial state
  searchOpen: false,
  searchQuery: '',
  selectedTags: [],
  pendingScrollTerm: null,

  // Graph initial state
  graphOpen: false,

  // Help overlay initial state
  helpOpen: false,

  openVault(path: string) {
    // One after the other: a file opened from outside may ask for another vault meanwhile.
    const run = vaultQueue.then(() => openVaultNow(path));
    vaultQueue = run.catch(() => undefined);
    return run;
  },

  async selectNote(id: string) {
    const nav = ++navigation;
    // Also waits for running saves, so the read below cannot return stale text.
    if (!(await get().flushPendingEdits()) || nav !== navigation) return;

    const note = get().notes.find((n) => n.id === id);
    if (!note) return;

    // Store only the body — the editor must never see the YAML frontmatter block,
    // because prosemirror-markdown has no YAML awareness and would mangle it on save.
    const raw = await ipc.readFile(note.path);
    const { body } = parseFrontmatter(raw);
    if (nav !== navigation) return;
    if (get().activeNoteId === id) {
      if (!get().isDirty) get().setActiveNoteContent(body);
      set({ sidebarOpen: false, activeConflict: null });
      return;
    }
    // Text typed into the old note while the new one was being read.
    if (!(await get().flushPendingEdits()) || nav !== navigation) return;
    set((s) => ({ activeNoteId: id, ...openedContent(s, body) }));
  },

  async saveNote(content: string, noteId: string | null = get().activeNoteId) {
    const target = get().notes.find((n) => n.id === noteId);
    if (!noteId || !target) {
      // A deleted note needs no save; an open one without a record must not fail silently.
      if (noteId && noteId === get().activeNoteId) {
        get().reportSaveError(new Error('The note no longer exists in the vault.'));
      }
      return false;
    }
    const savedRevision = editRevision;
    const { contentRevision } = get();
    const knownRenames = renames.length;
    /** Undefined for a note that is not open here: there is nothing to compare with. */
    const getBase = (id: string) =>
      (get().activeNoteId === id ? get().diskBody : null) ?? undefined;
    const baseAtCall = getBase(noteId);

    return enqueue(noteId, async () => {
      // Resolve the path only now: a rename may have been queued before this save.
      const { notes } = get();
      const newRenames = renames.slice(knownRenames);
      const path = newRenames.reduce(
        (current, { oldPath, newPath }) => (current === oldPath ? newPath : current),
        target.path
      );
      const note = notes.find((n) => n.id === noteId) ?? notes.find((n) => n.path === path);
      if (!note) return false;
      let textPath = target.path;
      const text = newRenames.reduce((current, rename) => {
        if (textPath === rename.oldPath) textPath = rename.newPath;
        return relinkAfterRename(current, textPath, rename, relinkOptions(rename));
      }, content);
      let conflict: ConflictRecord | null;
      try {
        // Not the base at the time of the call: the queue may have reconciled the file since.
        conflict = await ipc.writeFile(note.path, text, getBase(note.id) ?? baseAtCall);
      } catch (err) {
        get().reportSaveError(err);
        return false;
      }
      if (conflict) get().addConflict(conflict);
      set((s) => {
        // The id may have changed while the write was running.
        const current = s.notes.find((n) => n.id === s.activeNoteId);
        if (s.activeNoteId !== note.id && current?.path !== note.path) return s;
        return {
          saveError: null,
          diskBody: text,
          activeNoteContent: s.contentRevision === contentRevision ? text : s.activeNoteContent,
          isDirty: s.isDirty && editRevision !== savedRevision,
        };
      });
      return true;
    });
  },

  reportSaveError(error: unknown) {
    set({ saveError: errorMessage(error) });
  },

  async flushPendingEdits() {
    // Loop: the user may keep typing while a save is running.
    for (;;) {
      if (get().isDirty && editorFlush) {
        const before = editRevision;
        await editorFlush();
        if (get().isDirty && editRevision === before) return false;
      } else if (noteQueues.size > 0) {
        await Promise.allSettled(noteQueues.values());
      } else {
        return true;
      }
    }
  },

  async discardPendingEdits() {
    const note = get().notes.find((n) => n.id === get().activeNoteId);
    try {
      if (!note) throw new Error('ENOENT');
      const { body } = parseFrontmatter(await ipc.readFile(note.path));
      get().setActiveNoteContent(body);
    } catch (err) {
      // Nothing to go back to: close the note, and forget it if its file is gone.
      const gone = errorMessage(err).includes('ENOENT');
      set((s) => ({
        notes: gone ? s.notes.filter((n) => n.id !== note?.id) : s.notes,
        ...CLOSED_NOTE,
      }));
    }
  },

  async exportVault() {
    if (!(await get().flushPendingEdits())) return null;
    try {
      const target = await ipc.exportZip();
      if (target) set({ notice: { text: `Vault exported to ${target}`, isError: false } });
      return target;
    } catch (err) {
      set({ notice: { text: `Export failed: ${errorMessage(err)}`, isError: true } });
      return null;
    }
  },

  async createNote(title?: string, { dir, open = true } = {}) {
    if (!open) {
      const created = await ipc.createFile(title ?? 'Untitled', dir);
      get().upsertNoteRecord(created);
      return created;
    }
    const nav = ++navigation;
    if (!(await get().flushPendingEdits())) return null;
    const record = await ipc.createFile(title ?? 'Untitled', dir);
    // Read body only — same contract as selectNote.
    const raw = await ipc.readFile(record.path);
    const { body } = parseFrontmatter(raw);
    // Use the shared dedup path so that a synchronous synthesizeChanged('add') event
    // emitted by the mobile bridge before this return doesn't produce a duplicate.
    get().upsertNoteRecord(record);
    // Second flush: text typed while the note was being created.
    if (nav !== navigation || !(await get().flushPendingEdits()) || nav !== navigation) return record;
    set((s) => ({
      activeNoteId: record.id,
      ...openedContent(s, body),
      titleFocusNoteId: title === undefined ? record.id : null,
      // The graph would cover the new note.
      graphOpen: false,
    }));
    return record;
  },

  clearTitleFocus() {
    if (get().titleFocusNoteId !== null) set({ titleFocusNoteId: null });
  },

  async renameNote(id: string, newTitle: string) {
    if (!(await get().flushPendingEdits())) {
      throw new Error('Unsaved changes could not be saved; the note was not renamed.');
    }
    await relocateNote(id, (path) => ipc.renameFile(path, newTitle));
  },

  async moveNote(id: string, targetDir: string) {
    if (!(await get().flushPendingEdits())) {
      throw new Error('Unsaved changes could not be saved; the note was not moved.');
    }
    await relocateNote(id, (path) => ipc.moveFile(path, targetDir));
  },

  async deleteNote(id: string) {
    // Queued: a running save must not recreate the file after it was deleted.
    await enqueue(id, async () => {
      const note = get().notes.find((n) => n.id === id);
      if (!note) return;

      await ipc.deleteFile(note.path);
      set((s) => ({
        notes: s.notes.filter((n) => n.id !== id),
        ...(s.activeNoteId === id ? { ...CLOSED_NOTE, activeConflict: null } : {}),
      }));
    });
  },

  setDirty(dirty: boolean) {
    if (dirty) editRevision++;
    if (get().isDirty !== dirty) set({ isDirty: dirty });
  },

  setActiveNoteContent(content: string) {
    set((s) => {
      // Nothing new for the editor: keep its undo history and cursor.
      if (!s.isDirty && s.activeNoteContent === content) return { diskBody: content };
      return {
        activeNoteContent: content,
        diskBody: content,
        contentRevision: s.contentRevision + 1,
        isDirty: false,
        saveError: null,
      };
    });
  },

  async resolveConflict(conflict: ConflictRecord, mergedContent: string, base?: string) {
    const { activeNoteId, notes, vaultRoot } = get();
    const resolve = () =>
      ipc.resolveConflict(conflict.notePath, conflict.conflictFilePath, mergedContent, base);
    // Queued behind running saves, which would otherwise overwrite the merged text.
    const target = notes.find((n) => n.path === conflict.notePath);
    const { record, conflict: newer } = await (target ? enqueue(target.id, resolve) : resolve());
    setMergeDraft(vaultRoot, conflict.conflictFilePath, null);
    get().upsertNoteRecord(record);
    if (newer) {
      get().addConflict(newer);
      set({
        notice: {
          text:
            `Your merge of “${record.title}” is saved. A newer version arrived while you were ` +
            'merging; it was kept as another conflict to review.',
          isError: false,
        },
      });
    }
    get().removeConflict(conflict.conflictFilePath);
    // If the resolved note is currently open, push the merged content into the editor
    const activeNote = notes.find((n) => n.id === activeNoteId);
    if (activeNote?.path === conflict.notePath) {
      const { body } = parseFrontmatter(mergedContent);
      get().setActiveNoteContent(body);
    }
    set({ activeConflict: null });
  },

  setSidebarOpen(open: boolean) {
    set({ sidebarOpen: open });
  },

  toggleSidebar() {
    set((s) => ({ sidebarOpen: !s.sidebarOpen }));
  },

  setTheme(theme: 'dark' | 'light') {
    localStorage.setItem('theme', theme);
    set({ theme });
  },

  setAccent(accent: AccentPresetKey) {
    localStorage.setItem('accent', accent);
    set({ accent });
  },

  setTags: (noteId: string, tags: string[]) => patchFrontmatter(noteId, { tags }),

  setEmoji: (noteId: string, emoji: string | null) => patchFrontmatter(noteId, { emoji }),

  toggleFrontmatterPanel() {
    set((s) => ({ showFrontmatterPanel: !s.showFrontmatterPanel }));
  },

  upsertNoteRecord(record: NoteRecord) {
    set((s) => {
      const matches = (n: NoteRecord) => n.id === record.id || n.path === record.path;
      // The open note's file got another id: follow it, or its saves would find no note.
      const active = s.notes.find((n) => n.id === s.activeNoteId);
      const activeNoteId = active?.path === record.path ? record.id : s.activeNoteId;
      if (active && activeNoteId && activeNoteId !== active.id) {
        const running = noteQueues.get(active.id);
        if (running) noteQueues.set(activeNoteId, running);
      }
      if (!s.notes.some(matches)) return { notes: [...s.notes, record] };
      // Replace the first matching entry and discard any further duplicates
      // (self-healing: if a prior bug left two entries with the same id/path,
      // the next upsert collapses them to one).
      let replaced = false;
      const notes: NoteRecord[] = [];
      for (const n of s.notes) {
        if (matches(n)) {
          if (!replaced) { notes.push(record); replaced = true; }
          // additional collisions are silently dropped
        } else {
          notes.push(n);
        }
      }
      return { notes, activeNoteId };
    });
  },

  removeNoteRecord(relativePath: string) {
    const { notes, activeNoteId, isDirty } = get();
    const isActive = notes.some((n) => n.id === activeNoteId && n.path === relativePath);
    // Unsaved text wins over an external delete: keep the note, the next save restores the file.
    if (isActive && isDirty) return;
    // Our own rename may still be running when the watcher reports the old path as gone.
    // Decide afterwards: by then the record has its new path and stays.
    const running = isActive && activeNoteId ? noteQueues.get(activeNoteId) : undefined;
    if (running) {
      const retry = () => get().removeNoteRecord(relativePath);
      void running.then(retry, retry);
      return;
    }
    set((s) => {
      return {
        notes: s.notes.filter((n) => n.path !== relativePath),
        ...(isActive ? CLOSED_NOTE : {}),
      };
    });
  },

  async applyExternalChange(relativePath: string) {
    const openNote = () => {
      const note = get().notes.find((n) => n.id === get().activeNoteId);
      return note?.path === relativePath ? note : undefined;
    };
    const note = openNote();
    if (!note) return;
    // Queued: a save must not run between looking at the file and acting on it.
    await enqueue(note.id, async () => {
      let body: string;
      try {
        body = parseFrontmatter(await ipc.readFile(relativePath)).body;
      } catch {
        return; // file may be transiently unavailable
      }
      if (!openNote()) return; // switched notes meanwhile
      // Our own text, or a save has already dealt with the foreign version.
      if (body === get().diskBody) return;

      // Case 1: no unsaved edits — silently reload editor content
      if (!get().isDirty) {
        get().setActiveNoteContent(body);
        return;
      }
      // Case 2: local unsaved edits — save the external version as a conflict file
      try {
        get().addConflict(
          await ipc.createConflictFromExternal(relativePath, new Date().toISOString())
        );
        if (openNote()) set({ diskBody: body });
      } catch {
        // The base stays as it is, so the next save keeps the external version instead.
      }
    });
  },

  // ─── Graph ─────────────────────────────────────────────────────────────────

  // The graph replaces the editor, so save first.
  async toggleGraph() {
    if (get().isDirty && !(await get().flushPendingEdits())) return;
    set((s) => ({ graphOpen: !s.graphOpen, activeConflict: null }));
  },

  async setGraphOpen(open: boolean) {
    if (get().isDirty && !(await get().flushPendingEdits())) return;
    set({ graphOpen: open, activeConflict: null });
  },

  // ─── Help overlay ──────────────────────────────────────────────────────────

  toggleHelp() {
    set((s) => ({ helpOpen: !s.helpOpen }));
  },

  setHelpOpen(open: boolean) {
    set({ helpOpen: open });
  },

  // ─── Search / palette ───────────────────────────────────────────────────────

  toggleSearch() {
    set((s) => ({ searchOpen: !s.searchOpen, searchQuery: s.searchOpen ? '' : s.searchQuery }));
  },

  setSearchOpen(open: boolean) {
    set({ searchOpen: open });
    if (!open) set({ searchQuery: '' });
  },

  setSearchQuery(query: string) {
    set({ searchQuery: query });
  },

  toggleSelectedTag(tag: string) {
    set((s) => ({
      selectedTags: s.selectedTags.includes(tag)
        ? s.selectedTags.filter((t) => t !== tag)
        : [...s.selectedTags, tag],
    }));
  },

  clearSearch() {
    set({ searchOpen: false, searchQuery: '', selectedTags: [] });
  },

  setPendingScrollTerm(term: string | null) {
    set({ pendingScrollTerm: term });
  },

  runSearch(query: string): SearchResult[] {
    if (!searchIdx) return [];
    const { notes, selectedTags } = get();
    const results = search(searchIdx, query);
    if (selectedTags.length === 0) return results;
    // Intersect with tag filter
    const tagMatchIds = new Set(filterByTags(notes, selectedTags).map((n) => n.id));
    return results.filter((r) => tagMatchIds.has(r.noteId));
  },

  getTagFilteredNotes(): NoteRecord[] {
    const { notes, selectedTags } = get();
    return filterByTags(notes, selectedTags);
  },

  // ─── Imperative handle ─────────────────────────────────────────────────────

  registerEditorFlush(fn: (() => Promise<void>) | null) {
    editorFlush = fn;
  },

  registerEditorRewrite(fn: ((rewrite: TextRewrite) => void) | null) {
    editorRewrite = fn;
  },
}));

/** What a failed attempt to open another vault puts back. */
function vaultState(s: AppState) {
  const { vaultRoot, conflicts, syncMode, syncStatus } = s;
  const { syncRunning, syncDetail, heldDeletes, lastSyncedAt } = s;
  return {
    ...{ vaultRoot, conflicts, syncMode, syncStatus },
    ...{ syncRunning, syncDetail, heldDeletes, lastSyncedAt },
  };
}

async function openVaultNow(path: string): Promise<void> {
  const { getState: get, setState: set } = useStore;
  if (!(await get().flushPendingEdits())) {
    set({ vaultError: 'Unsaved changes could not be saved, so the vault was not switched.' });
    return;
  }
  navigation++;
  const previous = vaultState(get());
  // Close the note first: text typed while the new vault is opened would be saved into it.
  // Conflicts and the sync status are already reported while the vault opens.
  set({
    ...CLOSED_NOTE,
    ...syncStateForVault(path),
    vaultRoot: null,
    vaultOpening: true,
    vaultError: null,
    graphOpen: false,
  });
  let records: NoteRecord[];
  try {
    records = await ipc.openVault(path);
  } catch (err) {
    set({ ...previous, vaultOpening: false, vaultError: errorMessage(err) });
    return;
  }
  // Clear stale index immediately — runSearch returns [] until the new one is ready.
  searchIdx = null;
  // No await before this: notes pulled from now on are added to these records.
  set({
    vaultRoot: path,
    vaultOpening: false,
    notes: records,
    ...CLOSED_NOTE,
    searchQuery: '',
    selectedTags: [],
    sidebarOpen: false,
  });
  void get().loadSyncMode().catch(() => undefined);
  // Build off the main thread (Worker or sync fallback in Node/test).
  const gen = ++buildGeneration;
  buildIndexAsync(records).then((idx) => {
    if (gen === buildGeneration) searchIdx = idx;
  });
}

/** Points known conflicts, an open merge and its text to conflict copies that have moved. */
function followConflictCopies(moved: RenameResult['conflictsMoved'], notePath: string): void {
  if (moved.length === 0) return;
  const { vaultRoot } = useStore.getState();
  for (const { from, to } of moved) {
    const draft = getMergeDraft(vaultRoot, from);
    if (!draft) continue;
    setMergeDraft(vaultRoot, to, draft);
    setMergeDraft(vaultRoot, from, null);
  }
  const follow = (c: ConflictRecord): ConflictRecord => {
    const target = moved.find(({ from }) => from === c.conflictFilePath);
    return target ? { ...c, notePath, conflictFilePath: target.to } : c;
  };
  useStore.setState((s) => ({
    conflicts: s.conflicts.map(follow),
    activeConflict: s.activeConflict && follow(s.activeConflict),
  }));
}

/** What the rewriting of links needs to know about the other notes. */
function relinkOptions({ oldPath, newPath }: NoteRename): RelinkOptions {
  const oldTitle = posixBasename(oldPath, '.md');
  const others = useStore.getState().notes.filter((n) => n.path !== newPath && n.path !== oldPath);
  return {
    // Not looked up on disk: a path in the attachment folder of another note belongs to it.
    exists: (path) => others.some((n) => path.startsWith(`${attachmentDir(n.path)}/`)),
    exactCase: others.some((n) => n.title.toLowerCase() === oldTitle.toLowerCase()),
  };
}

/** Renames or moves the file of a note and brings the open text and the list in line. */
async function relocateNote(
  id: string,
  run: (path: string) => Promise<RenameResult>,
): Promise<void> {
  const { getState: get, setState: set } = useStore;
  // Queued like a save, so that saves triggered meanwhile go to the new path.
  await enqueue(id, async () => {
    const note = get().notes.find((n) => n.id === id);
    if (!note) return;
    const { renamed, propagated, attachmentsMoved, conflictsMoved } = await run(note.path);
    const rename = { oldPath: note.path, newPath: renamed.path, attachmentsMoved };
    renames.push(rename);
    followConflictCopies(conflictsMoved, renamed.path);
    set((s) => {
      // Build a map of path → updated record for the propagated notes.
      const propagatedByPath = new Map(propagated.map((r) => [r.path, r]));
      return {
        activeNoteId: s.activeNoteId === id ? renamed.id : s.activeNoteId,
        notes: s.notes.map((n) => {
          if (n.id === id || n.path === renamed.path) {
            return propagatedByPath.get(renamed.path) ?? renamed;
          }
          return propagatedByPath.get(n.path) ?? n;
        }),
      };
    });

    // The rename rewrote links on disk, to the note's attachments and to its title. Show
    // them, or the next save would revert them.
    const open = get().notes.find((n) => n.id === get().activeNoteId);
    const latest = [...propagated, renamed].find((r) => r.path === open?.path);
    if (!open || !latest) return;
    if (!get().isDirty) {
      get().setActiveNoteContent(latest.bodyText);
    } else {
      // Text was typed during the rename: keep it and change only the links.
      editorRewrite?.((content) => relinkAfterRename(content, open.path, rename, relinkOptions(rename)));
      set({ diskBody: latest.bodyText });
    }
  });
}

async function patchFrontmatter(
  noteId: string,
  patch: { tags: string[] } | { emoji: string | null },
): Promise<void> {
  const { getState: get } = useStore;
  const note = get().notes.find((n) => n.id === noteId);
  if (!note) return;

  // V1 fix: flush the editor's pending autosave first so the disk body is up
  // to date before updateFrontmatter reads it back.
  await get().flushPendingEdits();

  await enqueue(noteId, async () => {
    const path = get().notes.find((n) => n.id === noteId)?.path ?? note.path;
    const updated = await ipc.updateFrontmatter(path, patch);
    get().upsertNoteRecord(updated);
  });
}

// ─── Search index rebuild — subscribe to notes changes ─────────────────────────

useStore.subscribe((state, prev) => {
  if (state.notes === prev.notes) return;
  if (rebuildTimer) clearTimeout(rebuildTimer);
  rebuildTimer = setTimeout(() => {
    const gen = ++buildGeneration;
    buildIndexAsync(state.notes).then((idx) => {
      if (gen === buildGeneration) searchIdx = idx;
    });
  }, SEARCH_DEBOUNCE_MS);
});

// ─── Apply accent CSS variable + theme class on store changes ──────────────────

useStore.subscribe((state) => {
  const preset = ACCENT_PRESETS.find((p) => p.key === state.accent);
  if (preset) {
    const hex = preset.value;
    const r = parseInt(hex.slice(1, 3), 16);
    const g = parseInt(hex.slice(3, 5), 16);
    const b = parseInt(hex.slice(5, 7), 16);
    document.documentElement.style.setProperty('--accent', `${r} ${g} ${b}`);
  }
  document.documentElement.classList.toggle('dark', state.theme === 'dark');
});
