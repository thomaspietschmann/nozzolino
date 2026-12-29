import type { StateCreator } from 'zustand';
import type {
  ConflictRecord,
  HeldDeletes,
  SyncReport,
  SyncSettings,
  SyncStatus,
} from '@notes-app/common';
import { ipc } from './ipc.js';
import { getMergeDraft } from './mergeDrafts.js';
import type { AppState } from './store.js';

export interface Notice {
  text: string;
  isError: boolean;
}

/**
 * What is known about sync. The status dot is derived from all of it together, see
 * syncIndicator.ts; no single field says whether everything is synced.
 */
export interface SyncSlice {
  /** Null until the settings are loaded. */
  syncMode: SyncSettings['syncMode'] | null;
  /**
   * Last result of the built-in sync engine (server mode only). An error stays until a
   * pass succeeds; that a new attempt is running meanwhile shows in `syncRunning`.
   */
  syncStatus: SyncStatus;
  syncRunning: boolean;
  /** Reason for an error status. */
  syncDetail: string | null;
  /** When everything was last known to be synced (epoch ms). */
  lastSyncedAt: number | null;
  /** Deletions that wait for the user's decision. */
  heldDeletes: HeldDeletes | null;
  /** Whether the device has a network connection. */
  online: boolean;
  /** A sync that the user asked for is running. */
  manualSync: boolean;
  conflicts: ConflictRecord[];
  activeConflict: ConflictRecord | null;
  showSyncPanel: boolean;
  /** Short message about something that has just happened. */
  notice: Notice | null;

  loadSyncMode: () => Promise<void>;
  changeSyncSettings: (settings: SyncSettings) => Promise<void>;
  setSyncReport: (report: SyncReport) => void;
  setOnline: (online: boolean) => void;
  /** Saves pending edits and syncs now. Never rejects. */
  forceSync: () => Promise<void>;
  resolveHeldDeletes: (action: 'delete' | 'restore') => Promise<void>;
  addConflict: (record: ConflictRecord) => void;
  removeConflict: (conflictFilePath: string) => void;
  setActiveConflict: (conflict: ConflictRecord | null) => void;
  /** Opens the conflicted note with the merge view on top. */
  openConflict: (conflict: ConflictRecord) => Promise<void>;
  setSyncPanelOpen: (open: boolean) => void;
  setNotice: (notice: Notice | null) => void;
}

const lastSyncedKey = (vault: string) => `lastSyncedAt:${vault}`;

/** State for a vault that is about to be opened. */
export function syncStateForVault(vault: string) {
  const stored = Number(localStorage.getItem(lastSyncedKey(vault)));
  return {
    syncMode: null,
    syncStatus: 'syncing',
    syncRunning: false,
    syncDetail: null,
    heldDeletes: null,
    lastSyncedAt: stored > 0 ? stored : null,
    conflicts: [],
    activeConflict: null,
    showSyncPanel: false,
  } satisfies Partial<SyncSlice>;
}

export const createSyncSlice: StateCreator<AppState, [], [], SyncSlice> = (set, get) => ({
  syncMode: null,
  syncStatus: 'syncing',
  syncRunning: false,
  syncDetail: null,
  lastSyncedAt: null,
  heldDeletes: null,
  online: typeof navigator === 'undefined' || navigator.onLine !== false,
  manualSync: false,
  conflicts: [],
  activeConflict: null,
  showSyncPanel: false,
  notice: null,

  async loadSyncMode() {
    const { vaultRoot } = get();
    if (!vaultRoot) return; // every vault has its own settings
    const settings = await ipc.getSyncConfig();
    if (settings && get().vaultRoot === vaultRoot) set({ syncMode: settings.syncMode });
  },

  async changeSyncSettings(settings: SyncSettings) {
    // Before the call: the first reports for the new settings may arrive during it.
    const { vaultRoot } = get();
    if (vaultRoot) localStorage.removeItem(lastSyncedKey(vaultRoot));
    set({
      syncMode: settings.syncMode,
      syncStatus: 'syncing',
      syncRunning: false,
      syncDetail: null,
      heldDeletes: null,
      lastSyncedAt: null,
    });
    await ipc.setSyncConfig(settings);
  },

  setSyncReport({ status, detail, heldDeletes }: SyncReport) {
    if (status === 'syncing') {
      set((s) => ({
        syncRunning: true,
        syncStatus: s.syncStatus === 'synced' ? 'syncing' : s.syncStatus,
      }));
      return;
    }
    const { vaultRoot, heldDeletes: before } = get();
    const lastSyncedAt = status === 'synced' ? Date.now() : get().lastSyncedAt;
    if (status === 'synced' && vaultRoot) {
      localStorage.setItem(lastSyncedKey(vaultRoot), String(lastSyncedAt));
    }
    set({
      syncStatus: status,
      syncRunning: false,
      syncDetail: detail ?? null,
      lastSyncedAt,
      heldDeletes: heldDeletes ?? null,
      // Sync is paused until the user decides, so ask; but only once per set of files.
      ...(heldDeletes && JSON.stringify(heldDeletes) !== JSON.stringify(before)
        ? { showSyncPanel: true }
        : {}),
    });
  },

  setOnline(online: boolean) {
    set({ online });
  },

  async forceSync() {
    if (get().manualSync) return;
    set({ manualSync: true });
    try {
      await get().flushPendingEdits();
      await ipc.forceSync();
    } catch (err) {
      set({ notice: { text: `Sync failed: ${String(err)}`, isError: true } });
    } finally {
      set({ manualSync: false });
    }
    if (get().heldDeletes) set({ showSyncPanel: true });
  },

  async resolveHeldDeletes(action: 'delete' | 'restore') {
    const held = get().heldDeletes;
    // Exactly the files that were shown: more may have gone missing since.
    if (held) await ipc.resolveHeldDeletes(action, held);
  },

  addConflict(record: ConflictRecord) {
    set((s) => {
      const exists = s.conflicts.some((c) => c.conflictFilePath === record.conflictFilePath);
      return { conflicts: exists ? s.conflicts : [...s.conflicts, record] };
    });
  },

  removeConflict(conflictFilePath: string) {
    set((s) => {
      const isActive = s.activeConflict?.conflictFilePath === conflictFilePath;
      // The copy may vanish during a merge, e.g. because the conflict was resolved on
      // another device. Text that was already merged here must not vanish with it.
      const keepOpen = isActive && getMergeDraft(s.vaultRoot, conflictFilePath) !== null;
      return {
        conflicts: s.conflicts.filter((c) => c.conflictFilePath !== conflictFilePath),
        activeConflict: isActive && !keepOpen ? null : s.activeConflict,
      };
    });
  },

  setActiveConflict(conflict: ConflictRecord | null) {
    set({ activeConflict: conflict });
  },

  async openConflict(conflict: ConflictRecord) {
    set({ showSyncPanel: false });
    const note = get().notes.find((n) => n.path === conflict.notePath);
    if (note) {
      await get().selectNote(note.id);
      // Unsaved text could not be saved, or the user has gone elsewhere meanwhile.
      if (get().activeNoteId !== note.id) return;
    }
    if (get().graphOpen) await get().setGraphOpen(false);
    if (window.innerWidth < 768) get().setSidebarOpen(false);
    set({ activeConflict: conflict });
  },

  setSyncPanelOpen(open: boolean) {
    set({ showSyncPanel: open });
  },

  setNotice(notice: Notice | null) {
    set({ notice });
  },
});
