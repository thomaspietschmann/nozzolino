/**
 * Core domain types shared across all packages.
 * Derived from ADR-0004 (file format) and technical-guidelines §4.
 */

/** YAML frontmatter fields present in every .md note file. */
export interface Frontmatter {
  /** Stable UUIDv4, assigned lazily on first app save (ADR-0006). */
  id?: string;
  /** Flat tag list. Always an array, never a comma-string (ADR-0004). */
  tags: string[];
  /** Optional emoji shown as the node label in the graph view. */
  emoji?: string;
  /** ISO 8601 UTC. Set on first save; never updated afterwards. */
  created?: string;
  /** ISO 8601 UTC. Updated by the app on every save. */
  modified?: string;
  /** Allow arbitrary extra fields from externally edited files. */
  [key: string]: unknown;
}

/** A single directed relationship parsed from [[Title||TYPE]] syntax. */
export interface Outlink {
  /** The filename stem (title) of the target note. */
  targetTitle: string;
  /** The relationship type, or null for plain [[Title]] links. */
  relationshipType: string | null;
}

/**
 * In-memory representation of a note. Built from disk at startup;
 * never persisted. Source of truth is always the .md file.
 */
export interface NoteRecord {
  /**
   * Stable UUIDv4. May be in-memory only until the note is saved
   * through the app for the first time (ADR-0006).
   */
  id: string;
  /** Vault-relative path (POSIX, may include subdirectory segments, e.g. "projects/foo.md"). */
  path: string;
  /** Note title (filename stem without .md extension). */
  title: string;
  /** Emoji from frontmatter, or null if not set. */
  emoji: string | null;
  /** Tags from frontmatter. */
  tags: string[];
  /** Parsed outgoing wiki-links. */
  outlinks: Outlink[];
  /** Creation date from frontmatter (set on first app save). */
  created?: Date;
  /** Last-modified date from frontmatter or file system mtime. */
  modified: Date;
  /** Full plain text of the body, Markdown syntax stripped, for search indexing. */
  bodyText: string;
}

/** What a folder contains, found out without reading any file. */
export interface FolderOverview {
  noteCount: number;
  /** No files or folders at all, apart from hidden ones. */
  isEmpty: boolean;
  /** False if counting was cut short; there may be more notes. */
  complete: boolean;
}

/** Four possible sync states shown by the status dot. */
export type SyncStatus = 'synced' | 'syncing' | 'error' | 'offline';

/** Deletions a sync pass wanted to make but held back because they look like data loss. */
export interface HeldDeletes {
  /** Files that would have been deleted from the local vault. */
  local: string[];
  /** Files that would have been deleted from the server. */
  remote: string[];
}

/** What the sync engine tells the UI (server mode only). */
export interface SyncReport {
  status: SyncStatus;
  /** Why the pass failed, in words for the user. */
  detail?: string;
  /** Waits for an answer through SYNC_RESOLVE_HELD_DELETES; sync is paused until then. */
  heldDeletes?: HeldDeletes;
}

/** A detected conflict between two versions of the same note. */
export interface ConflictRecord {
  /** ID of the note that has a conflict. */
  noteId: string;
  /** Absolute path to the primary note file. */
  notePath: string;
  /** Absolute path to the conflict copy (e.g. note.sync-conflict-…md). */
  conflictFilePath: string;
  /** When the conflict was first detected. */
  detectedAt: Date;
}

/** Result of marking a conflict as resolved. */
export interface ConflictResolution {
  /** The note with the merged text. */
  record: NoteRecord;
  /** A version that arrived during the merge and was kept as another conflict, if any. */
  conflict: ConflictRecord | null;
}

/** Persistent vault settings stored in app user data (not in the vault). */
export interface VaultConfig {
  /** Absolute path to the vault root directory. */
  vaultPath: string;
  /** Which sync mechanism is active. */
  syncMode: 'syncthing' | 'server' | 'none';
  /** URL of the bundled sync server (server mode only). */
  serverUrl?: string;
  /** Bearer token for the sync server (server mode only). */
  syncToken?: string;
}

/** Sync configuration subset persisted in app user data and edited in settings (M7). */
export interface SyncSettings {
  /** Which sync mechanism is active. */
  syncMode: 'syncthing' | 'server' | 'none';
  /** URL of the bundled sync server (server mode only). */
  serverUrl?: string;
  /** Bearer token for the sync server (server mode only). */
  syncToken?: string;
}

/** A single result returned by the search package. */
/** Plain-text excerpt split around the matched text (`match` is empty without a body hit). */
export interface SearchSnippet {
  before: string;
  match: string;
  after: string;
}

export interface SearchResult {
  noteId: string;
  title: string;
  /** ~150-character excerpt of body text around the first match. */
  snippet: SearchSnippet;
  /** Relevance rank, higher is better. */
  score: number;
}

/** A Markdown file the OS asked the app to open, resolved to a vault. */
export type OpenFileRequest =
  | {
      kind: 'note';
      vaultPath: string;
      relativePath: string;
      /** The folder is not a known vault: it must not be opened without asking. */
      needsConfirm: boolean;
    }
  /** Android: the file is in no vault, but could be copied into the open one. */
  | { kind: 'copy'; file: string }
  | { kind: 'rejected'; file: string; reason: string };
