import { IPC } from '@notes-app/common';
import type {
  NoteRecord,
  ConflictRecord,
  ConflictResolution,
  FolderOverview,
  HeldDeletes,
  OpenFileRequest,
  SyncReport,
  SyncSettings,
} from '@notes-app/common';

export interface TestConnectionResult {
  ok: boolean;
  version?: string;
  error?: string;
}

/** Mirror of @notes-app/import's ImportSummary (kept local so ui stays decoupled). */
export interface ImportSummary {
  noteCount: number;
  tagCount: number;
  linkCount: number;
  unresolvedLinks: number;
  attachmentCount: number;
  renamed: { from: string; to: string }[];
  skipped: string[];
  missingAttachments: string[];
}

/** Mirror of @notes-app/vault's RenameResult. */
export interface RenameResult {
  renamed: NoteRecord;
  propagated: NoteRecord[];
  attachmentsMoved: boolean;
  conflictsMoved: { from: string; to: string }[];
}

export interface RecentVault {
  path: string;
  name: string;
  lastOpened: string;
}

export interface FileChangedEvent {
  event: 'add' | 'change' | 'unlink';
  relativePath: string;
  record?: NoteRecord;
  /** True when the event echoes the app's own last write — not an external modification. */
  selfWrite?: boolean;
}

/**
 * Conflict copies currently being created, by note path. An autosave of the same note
 * must wait: it would overwrite the external version before it has been copied.
 */
const pendingConflictCopies = new Map<string, Promise<unknown>>();

export const ipc = {
  openFolder(): Promise<string | null> {
    return window.electronAPI.invoke<string | null>(IPC.DIALOG_OPEN_FOLDER);
  },

  openVault(vaultPath: string): Promise<NoteRecord[]> {
    return window.electronAPI.invoke<NoteRecord[]>(IPC.VAULT_OPEN, vaultPath);
  },

  /** The Markdown file the OS asked to open, once. */
  takeOpenFile(): Promise<OpenFileRequest | null> {
    return window.electronAPI.invoke<OpenFileRequest | null>(IPC.OPEN_FILE_TAKE);
  },

  openFileNote(vaultPath: string, relativePath: string): Promise<NoteRecord> {
    return window.electronAPI.invoke<NoteRecord>(IPC.OPEN_FILE_NOTE, vaultPath, relativePath);
  },

  /** Android: copies the file of the last request into the vault. */
  copyOpenFile(): Promise<NoteRecord> {
    return window.electronAPI.invoke<NoteRecord>(IPC.OPEN_FILE_COPY);
  },

  onOpenFileRequested(handler: () => void): () => void {
    return window.electronAPI.on(IPC.OPEN_FILE_REQUESTED, handler);
  },

  /** What is in a folder the user picked; null if it has been opened as a vault before. */
  inspectVault(vaultPath: string): Promise<FolderOverview | null> {
    return window.electronAPI.invoke<FolderOverview | null>(IPC.VAULT_INSPECT, vaultPath);
  },

  getRecentVaults(): Promise<RecentVault[]> {
    return window.electronAPI.invoke<RecentVault[]>(IPC.VAULT_GET_RECENT);
  },

  readFile(relativePath: string): Promise<string> {
    return window.electronAPI.invoke<string>(IPC.FILE_READ, relativePath);
  },

  /**
   * Saves a note body. `base` is the body the edit started from; if the file has changed
   * since, that version is kept as a conflict copy, which is returned.
   */
  async writeFile(
    relativePath: string,
    content: string,
    base?: string
  ): Promise<ConflictRecord | null> {
    await pendingConflictCopies.get(relativePath)?.catch(() => undefined);
    return window.electronAPI.invoke<ConflictRecord | null>(
      IPC.FILE_WRITE,
      relativePath,
      content,
      base
    );
  },

  /** Creates an empty note in the folder `dir`, by default the vault root. */
  createFile(title: string, dir?: string): Promise<NoteRecord> {
    return window.electronAPI.invoke<NoteRecord>(IPC.FILE_CREATE, title, dir);
  },

  /** Moves a note to the folder `targetDir`, '' for the vault root. */
  moveFile(relativePath: string, targetDir: string): Promise<RenameResult> {
    return window.electronAPI.invoke<RenameResult>(IPC.FILE_MOVE, relativePath, targetDir);
  },

  /** Creates a folder and returns its path. */
  createFolder(parent: string, name: string): Promise<string> {
    return window.electronAPI.invoke<string>(IPC.FOLDER_CREATE, parent, name);
  },

  /** Folders without files. All others follow from the note paths. */
  listEmptyFolders(): Promise<string[]> {
    return window.electronAPI.invoke<string[]>(IPC.FOLDER_LIST);
  },

  renameFile(relativePath: string, newTitle: string): Promise<RenameResult> {
    return window.electronAPI.invoke<RenameResult>(IPC.FILE_RENAME, relativePath, newTitle);
  },

  deleteFile(relativePath: string): Promise<void> {
    return window.electronAPI.invoke<void>(IPC.FILE_DELETE, relativePath);
  },

  saveImage(base64: string, ext: string, activePath: string): Promise<string> {
    return window.electronAPI.invoke<string>(IPC.IMAGE_SAVE, base64, ext, activePath);
  },

  /** Image data for a destination written in a note; null if there is no such image. */
  readImage(notePath: string, src: string): Promise<{ base64: string; mime: string } | null> {
    return window.electronAPI.invoke(IPC.IMAGE_READ, notePath, src);
  },

  /** Opens a link destination in the browser or the default app of the OS. */
  openLink(notePath: string, href: string): Promise<void> {
    return window.electronAPI.invoke<void>(IPC.LINK_OPEN, notePath, href);
  },

  /** Link destination for a dropped file; null where files have no path. */
  async linkForFile(notePath: string, file: File): Promise<string | null> {
    const absolutePath = window.electronAPI.getPathForFile?.(file);
    if (!absolutePath) return null;
    return window.electronAPI.invoke<string>(IPC.LINK_FOR_FILE, notePath, absolutePath);
  },

  /** Lets the user choose a file to link; null if cancelled. */
  pickFileLink(notePath: string): Promise<{ name: string; href: string } | null> {
    return window.electronAPI.invoke(IPC.LINK_PICK_FILE, notePath);
  },

  updateFrontmatter(
    relativePath: string,
    patch: Partial<{ tags: string[]; emoji: string | null }>
  ): Promise<NoteRecord> {
    return window.electronAPI.invoke<NoteRecord>(IPC.FILE_UPDATE_FRONTMATTER, relativePath, patch);
  },

  getBacklinks(noteId: string): Promise<NoteRecord[]> {
    return window.electronAPI.invoke<NoteRecord[]>(IPC.VAULT_GET_BACKLINKS, noteId);
  },

  onFileChanged(handler: (event: FileChangedEvent) => void): () => void {
    return window.electronAPI.on(IPC.VAULT_FILE_CHANGED, handler as (...args: unknown[]) => void);
  },

  onFileDeleted(handler: (relativePath: string) => void): () => void {
    return window.electronAPI.on(IPC.VAULT_FILE_DELETED, handler as (...args: unknown[]) => void);
  },

  onConflictDetected(handler: (record: ConflictRecord) => void): () => void {
    return window.electronAPI.on(IPC.VAULT_CONFLICT_DETECTED, handler as (...args: unknown[]) => void);
  },

  onConflictRemoved(handler: (conflictFilePath: string) => void): () => void {
    return window.electronAPI.on(IPC.VAULT_CONFLICT_REMOVED, handler as (...args: unknown[]) => void);
  },

  /** `base` is the file content the merge started from; a newer version is kept as a copy. */
  resolveConflict(
    notePath: string,
    conflictFilePath: string,
    mergedContent: string,
    base?: string
  ): Promise<ConflictResolution> {
    return window.electronAPI.invoke<ConflictResolution>(
      IPC.SYNC_RESOLVE_CONFLICT,
      notePath,
      conflictFilePath,
      mergedContent,
      base
    );
  },

  async createConflictFromExternal(notePath: string, timestamp: string): Promise<ConflictRecord> {
    const copy = window.electronAPI.invoke<ConflictRecord>(IPC.SYNC_CREATE_CONFLICT_FROM_EXTERNAL, notePath, timestamp);
    pendingConflictCopies.set(notePath, copy);
    try {
      return await copy;
    } finally {
      if (pendingConflictCopies.get(notePath) === copy) pendingConflictCopies.delete(notePath);
    }
  },

  /** The app is about to quit or be suspended: save now, then report the result. */
  onFlushRequest(handler: () => Promise<boolean>): () => void {
    return window.electronAPI.on(IPC.APP_FLUSH_REQUEST, () => {
      void handler()
        .catch(() => false)
        .then((saved) => window.electronAPI.invoke<void>(IPC.APP_FLUSH_DONE, saved));
    });
  },

  exportZip(): Promise<string | null> {
    return window.electronAPI.invoke<string | null>(IPC.EXPORT_ZIP);
  },

  // ─── Sync — server mode (M7) ──────────────────────────────────────────────
  /** Settings of the open vault; null without one. */
  getSyncConfig(): Promise<SyncSettings | null> {
    return window.electronAPI.invoke<SyncSettings | null>(IPC.SYNC_GET_CONFIG);
  },

  setSyncConfig(config: SyncSettings): Promise<void> {
    return window.electronAPI.invoke<void>(IPC.SYNC_SET_CONFIG, config);
  },

  testConnection(url: string, token: string): Promise<TestConnectionResult> {
    return window.electronAPI.invoke<TestConnectionResult>(IPC.SYNC_TEST_CONNECTION, url, token);
  },

  /** `remind`: ask again about deletions that are held back. */
  forceSync(remind = true): Promise<void> {
    return window.electronAPI.invoke<void>(IPC.SYNC_FORCE_SYNC, remind);
  },

  /** Answers for exactly the files in `held`; see SyncReport.heldDeletes. */
  resolveHeldDeletes(action: 'delete' | 'restore', held: HeldDeletes): Promise<void> {
    return window.electronAPI.invoke<void>(IPC.SYNC_RESOLVE_HELD_DELETES, action, held);
  },

  onSyncStatusChanged(handler: (report: SyncReport) => void): () => void {
    return window.electronAPI.on(IPC.SYNC_STATUS_CHANGED, handler as (...args: unknown[]) => void);
  },

  // ─── Import — Anytype (M8) ────────────────────────────────────────────────
  pickAnytypeFile(): Promise<string | null> {
    return window.electronAPI.invoke<string | null>(IPC.IMPORT_ANYTYPE_PICK);
  },

  previewAnytypeImport(filePath: string): Promise<ImportSummary> {
    return window.electronAPI.invoke<ImportSummary>(IPC.IMPORT_ANYTYPE_PREVIEW, filePath);
  },

  runAnytypeImport(filePath: string): Promise<ImportSummary> {
    return window.electronAPI.invoke<ImportSummary>(IPC.IMPORT_ANYTYPE_RUN, filePath);
  },

  previewAnytypeImportBytes(bytes: Uint8Array): Promise<ImportSummary> {
    return window.electronAPI.invoke<ImportSummary>(IPC.IMPORT_ANYTYPE_PREVIEW_BYTES, bytes);
  },

  runAnytypeImportBytes(bytes: Uint8Array): Promise<ImportSummary> {
    return window.electronAPI.invoke<ImportSummary>(IPC.IMPORT_ANYTYPE_RUN_BYTES, bytes);
  },

  onImportProgress(handler: (p: { done: number; total: number }) => void): () => void {
    return window.electronAPI.on(IPC.IMPORT_PROGRESS, handler as (...args: unknown[]) => void);
  },
};
