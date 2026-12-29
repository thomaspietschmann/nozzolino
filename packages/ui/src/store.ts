import { create } from 'zustand';
import type { NoteRecord, AccentPresetKey, SyncStatus, ConflictRecord } from '@notes-app/common';
import { ACCENT_PRESETS, SEARCH_DEBOUNCE_MS, parseFrontmatter } from '@notes-app/common';
import { search, filterByTags } from '@notes-app/search';
import type { SearchIndex } from '@notes-app/search';
import { buildIndexAsync } from './search/buildIndexAsync.js';
import type { SearchResult } from '@notes-app/common';
import { ipc } from './ipc.js';

// ─── Types ────────────────────────────────────────────────────────────────────

export interface AppState {
  // Vault
  vaultRoot: string | null;
  notes: NoteRecord[];
  /** Distinct relationship types used across the vault — for autocomplete. */
  relationshipTypes: string[];
  activeNoteId: string | null;
  activeNoteContent: string | null;
  isDirty: boolean;
  /** Message of the last failed save; cleared by the next successful one. */
  saveError: string | null;
  /**
   * Bumped whenever content is pushed INTO the editor (note opened, external
   * reload, conflict resolved) — never by the editor's own saves.
   */
  contentRevision: number;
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

  // Sync
  syncStatus: SyncStatus;
  conflicts: ConflictRecord[];
  activeConflict: ConflictRecord | null;
  showConflictsPanel: boolean;

  // Actions — vault / notes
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
  createNote: (title: string) => Promise<void>;
  renameNote: (id: string, newTitle: string) => Promise<void>;
  deleteNote: (id: string) => Promise<void>;
  setDirty: (dirty: boolean) => void;
  setActiveNoteContent: (content: string) => void;
  setSyncStatus: (status: SyncStatus) => void;
  addConflict: (record: ConflictRecord) => void;
  removeConflict: (conflictFilePath: string) => void;
  setActiveConflict: (conflict: ConflictRecord | null) => void;
  toggleConflictsPanel: () => void;
  resolveConflict: (conflict: ConflictRecord, mergedContent: string) => Promise<void>;
  setSidebarOpen: (open: boolean) => void;
  toggleSidebar: () => void;
  setTheme: (theme: 'dark' | 'light') => void;
  setAccent: (accent: AccentPresetKey) => void;
  setTags: (noteId: string, tags: string[]) => Promise<void>;
  toggleFrontmatterPanel: () => void;
  upsertNoteRecord: (record: NoteRecord) => void;
  removeNoteRecord: (relativePath: string) => void;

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
}

// ─── Module-level search index singleton (not in Zustand — not serializable) ──

let searchIdx: SearchIndex | null = null;
let rebuildTimer: ReturnType<typeof setTimeout> | null = null;
/** Monotonic counter — only the latest async build win. */
let buildGeneration = 0;
/** Imperative flush registered by NoteEditor. */
let editorFlush: (() => Promise<void>) | null = null;
/** Incremented per edit, so a finished save knows whether newer edits exist. */
let editRevision = 0;
/** Incremented per navigation; an overtaken navigation must not apply its result. */
let navigation = 0;
/** Tail of the operation chain per note id — file operations on one note never overlap. */
const noteQueues = new Map<string, Promise<unknown>>();

function enqueue<T>(noteId: string, task: () => Promise<T>): Promise<T> {
  const previous = noteQueues.get(noteId);
  // Start immediately when idle: on pagehide there may be no later tick.
  const run = previous ? previous.then(task, task) : task();
  noteQueues.set(noteId, run);
  const cleanup = () => {
    if (noteQueues.get(noteId) === run) noteQueues.delete(noteId);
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
  isDirty: false,
  saveError: null,
} as const;

/** State patch that shows `body` in a fresh editor. */
function openedContent(s: AppState, body: string) {
  return {
    activeNoteContent: body,
    isDirty: false,
    saveError: null,
    contentRevision: s.contentRevision + 1,
    editorSession: s.editorSession + 1,
  };
}

// ─── Store ────────────────────────────────────────────────────────────────────

const savedTheme = (localStorage.getItem('theme') as 'dark' | 'light' | null) ?? 'dark';
const savedAccent = (localStorage.getItem('accent') as AccentPresetKey | null) ?? 'indigo';

export const useStore = create<AppState>((set, get) => ({
  vaultRoot: null,
  notes: [],
  relationshipTypes: [],
  activeNoteId: null,
  activeNoteContent: null,
  isDirty: false,
  saveError: null,
  contentRevision: 0,
  editorSession: 0,
  sidebarOpen: typeof window !== 'undefined' && window.innerWidth >= 768,
  theme: savedTheme,
  accent: savedAccent,
  showFrontmatterPanel: false,
  syncStatus: 'synced',
  conflicts: [],
  activeConflict: null,
  showConflictsPanel: false,

  // Search / palette initial state
  searchOpen: false,
  searchQuery: '',
  selectedTags: [],
  pendingScrollTerm: null,

  // Graph initial state
  graphOpen: false,

  // Help overlay initial state
  helpOpen: false,

  async openVault(path: string) {
    if (!(await get().flushPendingEdits())) return;
    navigation++;
    const records = await ipc.openVault(path);
    const relTypes = await ipc.getRelationshipTypes();
    // Clear stale index immediately — runSearch returns [] until the new one is ready.
    searchIdx = null;
    set({
      vaultRoot: path,
      notes: records,
      relationshipTypes: relTypes,
      activeNoteId: null,
      activeNoteContent: null,
      isDirty: false,
      saveError: null,
      searchQuery: '',
      selectedTags: [],
    });
    // Build off the main thread (Worker or sync fallback in Node/test).
    const gen = ++buildGeneration;
    buildIndexAsync(records).then((idx) => {
      if (gen === buildGeneration) searchIdx = idx;
    });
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

    return enqueue(noteId, async () => {
      // Resolve the path only now: a rename may have been queued before this save.
      const { notes } = get();
      const note =
        notes.find((n) => n.id === noteId) ?? notes.find((n) => n.path === target.path);
      if (!note) return false;
      try {
        await ipc.writeFile(note.path, content);
      } catch (err) {
        get().reportSaveError(err);
        return false;
      }
      set((s) => {
        if (s.activeNoteId !== note.id) return s;
        return {
          saveError: null,
          activeNoteContent:
            s.contentRevision === contentRevision ? content : s.activeNoteContent,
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
    return ipc.exportZip();
  },

  async createNote(title: string) {
    const nav = ++navigation;
    if (!(await get().flushPendingEdits())) return;
    const record = await ipc.createFile(title);
    // Read body only — same contract as selectNote.
    const raw = await ipc.readFile(record.path);
    const { body } = parseFrontmatter(raw);
    // Use the shared dedup path so that a synchronous synthesizeChanged('add') event
    // emitted by the mobile bridge before this return doesn't produce a duplicate.
    get().upsertNoteRecord(record);
    // Second flush: the wikilink menu inserts its link right after calling createNote.
    if (nav !== navigation || !(await get().flushPendingEdits()) || nav !== navigation) return;
    set((s) => ({ activeNoteId: record.id, ...openedContent(s, body) }));
  },

  async renameNote(id: string, newTitle: string) {
    if (!(await get().flushPendingEdits())) {
      throw new Error('Unsaved changes could not be saved; the note was not renamed.');
    }

    // Queued like a save, so that saves triggered meanwhile go to the new path.
    await enqueue(id, async () => {
      const note = get().notes.find((n) => n.id === id);
      if (!note) return;
      const { renamed, propagated } = await ipc.renameFile(note.path, newTitle);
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

      // The note links to itself: show the rewritten links, or the next save would revert them.
      if (propagated.some((r) => r.path === renamed.path) && get().activeNoteId === renamed.id) {
        const { body } = parseFrontmatter(await ipc.readFile(renamed.path));
        if (get().activeNoteId === renamed.id && !get().isDirty) get().setActiveNoteContent(body);
      }
    });
  },

  async deleteNote(id: string) {
    // Queued: a running save must not recreate the file after it was deleted.
    await enqueue(id, async () => {
      const note = get().notes.find((n) => n.id === id);
      if (!note) return;

      await ipc.deleteFile(note.path);
      set((s) => ({
        notes: s.notes.filter((n) => n.id !== id),
        ...(s.activeNoteId === id ? CLOSED_NOTE : {}),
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
      if (!s.isDirty && s.activeNoteContent === content) return s;
      return {
        activeNoteContent: content,
        contentRevision: s.contentRevision + 1,
        isDirty: false,
        saveError: null,
      };
    });
  },

  setSyncStatus(status: SyncStatus) {
    set({ syncStatus: status });
  },

  addConflict(record: ConflictRecord) {
    set((s) => {
      // Dedupe by conflictFilePath
      const exists = s.conflicts.some((c) => c.conflictFilePath === record.conflictFilePath);
      const conflicts = exists ? s.conflicts : [...s.conflicts, record];
      return { conflicts, syncStatus: 'error' };
    });
  },

  removeConflict(conflictFilePath: string) {
    set((s) => {
      const conflicts = s.conflicts.filter((c) => c.conflictFilePath !== conflictFilePath);
      return {
        conflicts,
        activeConflict:
          s.activeConflict?.conflictFilePath === conflictFilePath ? null : s.activeConflict,
        syncStatus: conflicts.length === 0 ? 'synced' : 'error',
      };
    });
  },

  setActiveConflict(conflict: ConflictRecord | null) {
    set({ activeConflict: conflict });
  },

  toggleConflictsPanel() {
    set((s) => ({ showConflictsPanel: !s.showConflictsPanel }));
  },

  async resolveConflict(conflict: ConflictRecord, mergedContent: string) {
    const { activeNoteId, notes } = get();
    set({ syncStatus: 'syncing' });
    const resolve = () =>
      ipc.resolveConflict(conflict.notePath, conflict.conflictFilePath, mergedContent);
    // Queued behind running saves, which would otherwise overwrite the merged text.
    const target = notes.find((n) => n.path === conflict.notePath);
    const updatedRecord = await (target ? enqueue(target.id, resolve) : resolve());
    get().upsertNoteRecord(updatedRecord);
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

  async setTags(noteId: string, tags: string[]) {
    const { notes } = get();
    const note = notes.find((n) => n.id === noteId);
    if (!note) return;

    // V1 fix: flush the editor's pending autosave first so the disk body is up
    // to date before updateFrontmatter reads it back.
    await get().flushPendingEdits();

    await enqueue(noteId, async () => {
      const path = get().notes.find((n) => n.id === noteId)?.path ?? note.path;
      const updated = await ipc.updateFrontmatter(path, { tags });
      get().upsertNoteRecord(updated);
    });
  },

  toggleFrontmatterPanel() {
    set((s) => ({ showFrontmatterPanel: !s.showFrontmatterPanel }));
  },

  upsertNoteRecord(record: NoteRecord) {
    set((s) => {
      const matches = (n: NoteRecord) => n.id === record.id || n.path === record.path;
      // The open note's file got another id: follow it, or its saves would find no note.
      const active = s.notes.find((n) => n.id === s.activeNoteId);
      const activeNoteId = active?.path === record.path ? record.id : s.activeNoteId;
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

  // ─── Graph ─────────────────────────────────────────────────────────────────

  // The graph replaces the editor, so save first.
  async toggleGraph() {
    if (get().isDirty && !(await get().flushPendingEdits())) return;
    set((s) => ({ graphOpen: !s.graphOpen }));
  },

  async setGraphOpen(open: boolean) {
    if (get().isDirty && !(await get().flushPendingEdits())) return;
    set({ graphOpen: open });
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
}));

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
