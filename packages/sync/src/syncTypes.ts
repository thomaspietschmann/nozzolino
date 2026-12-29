import type { HeldDeletes, SyncReport, SyncStatus } from '@notes-app/common';

export type { HeldDeletes } from '@notes-app/common';

/** One file as reported by the server's GET /api/files. */
export interface ServerFileEntry {
  path: string;
  etag: string;
  mtime: number;
}

/**
 * Structural subset of VaultFS the SyncEngine needs. Declared here (not imported
 * from @notes-app/vault) to avoid a vault→sync→vault dependency cycle; the
 * concrete NodeVaultFS / CapacitorVaultFS / MemoryVaultFS all satisfy it.
 */
export interface SyncFS {
  readFile(path: string): Promise<string>;
  /**
   * `expected` is the note text the engine compared against (null: no file). Implementations
   * that share the vault with an editor must reject if the file differs from it by now.
   */
  writeFile(path: string, content: string, expected?: string | null): Promise<void>;
  /** See writeFile for `expected`. */
  deleteFile(path: string, expected?: string): Promise<void>;
  /** With `mtime` (epoch ms), unchanged files are not read again on every pass. */
  listDirectory(path: string): Promise<{ path: string; isDirectory: boolean; mtime?: number }[]>;
  exists(path: string): Promise<boolean>;
  /** Read a binary attachment, returning its bytes as base64. */
  readBinaryFile(path: string): Promise<string>;
  /** Write a binary attachment from base64 bytes. */
  writeBinaryFile(path: string, base64: string): Promise<void>;
}

/** Persisted map of last-acknowledged server ETags, keyed by vault-relative path. */
export interface EtagCache {
  load(): Promise<void>;
  get(path: string): string | undefined;
  set(path: string, etag: string): void;
  delete(path: string): void;
  keys(): string[];
  persist(): Promise<void>;
}

/** Result of a single sync pass. */
export interface SyncResult {
  pushed: string[];
  pulled: string[];
  conflicted: string[];
  deletedLocal: string[];
  deletedRemote: string[];
  /** Paths that could not be synced; they are retried on the next pass. */
  failed: { path: string; error: unknown }[];
  /** Conflict copies of attachments, created before the server version was written. */
  attachmentCopies: string[];
  /** Set when a suspicious mass deletion stopped the pass. Nothing was synced then. */
  heldDeletes?: HeldDeletes;
  status: SyncStatus;
  /** Why `status` is not 'synced', in words for the user. */
  detail?: string;
}

export interface SyncDeps {
  client: SyncTransport;
  fs: SyncFS;
  cache: EtagCache;
  /** Compute the server-compatible ETag (sha256, first 16 hex) of UTF-8 content. */
  hash: (content: string) => string | Promise<string>;
  /**
   * Both-sides-changed conflict. Implementations snapshot the current local file
   * into a conflict copy (M5 flow) and then write `serverContent` to the primary path.
   */
  onConflict: (path: string, serverContent: string) => Promise<void>;
  /** Surface the running sync status to the UI (the 4-state dot), with the reason for errors. */
  onStatus: (status: SyncStatus, info: Omit<SyncReport, 'status'>) => void;
  /**
   * Whether the device has a network connection at all. It decides if an unreachable
   * server is reported as 'offline' (no network) or as 'error'. Default: it has one.
   */
  isOnline?: () => boolean;
  /** Called after the engine writes a pulled file locally (index refresh + self-write attribution). */
  onLocalWrite?: (path: string, content: string) => void | Promise<void>;
  /** Called after the engine deletes a file locally. */
  onLocalDelete?: (path: string) => void | Promise<void>;
  /**
   * Called when a mass deletion was held back, once per distinct set of files.
   * Answer with SyncEngine.resolveHeldDeletes; until then every pass ends in 'error'.
   */
  onHeldDeletes?: (held: HeldDeletes) => void;
  /**
   * Filter for which vault paths participate in sync. Default: notes and attachments
   * in any folder, excluding conflict copies, *.tmp and anything under a dot-folder.
   */
  shouldSync?: (path: string) => boolean;
}

/** HTTP transport surface implemented by SyncClient (mockable in tests). */
export interface SyncTransport {
  listFiles(): Promise<ServerFileEntry[]>;
  getFile(path: string): Promise<{ content: string; etag: string }>;
  /** Without `ifMatch` the upload only creates: an existing server file is a conflict. */
  putFile(
    path: string,
    content: string,
    ifMatch?: string,
  ): Promise<
    | { ok: true; etag: string }
    | { ok: false; conflict: true; serverContent: string; etag: string }
  >;
  /** Rejects with a SyncError of status 409 when the server copy no longer matches `ifMatch`. */
  deleteFile(path: string, ifMatch?: string): Promise<void>;
  health(): Promise<{ ok: boolean; version: string }>;
  /** Cancels all running requests; they reject. */
  abort?(): void;
  /** Fetch a binary attachment's raw bytes + ETag. */
  getBinary(path: string): Promise<{ bytes: Uint8Array; etag: string }>;
  /**
   * Upload a binary attachment's raw bytes. On a 409 the server's content is not
   * returned; the engine fetches it and keeps the local version as a conflict copy.
   */
  putBinary(
    path: string,
    bytes: Uint8Array,
    ifMatch?: string,
  ): Promise<{ ok: true; etag: string } | { ok: false; conflict: true; etag: string }>;
}
