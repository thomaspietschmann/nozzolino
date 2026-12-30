import type { SyncReport, SyncStatus } from '@notes-app/common';
import { base64ToBytes, bytesToBase64, sha256Hex16Bytes } from '@notes-app/common';
import { freeConflictPath, isConflictFile } from './conflicts.js';
import { SyncError } from './SyncClient.js';
import type {
  HeldDeletes,
  ServerFileEntry,
  SyncDeps,
  SyncFS,
  SyncResult,
  SyncTransport,
} from './syncTypes.js';

/** An mtime younger than this may be shared by a later write in the same clock tick. */
const MTIME_SETTLED_MS = 5_000;

/** Up to this many deletions per pass are always considered intentional. */
const MASS_DELETE_MIN = 3;

/**
 * Default sync filter: include both notes (`.md`) and binary attachments
 * (e.g. `files/img.png`) in any folder. Excludes conflict copies, *.tmp scratch
 * files, and everything that is or lives under a dotfile / dot-folder.
 */
const defaultShouldSync = (path: string): boolean => {
  if (isConflictFile(path)) return false;
  if (path.endsWith('.tmp')) return false;
  return !path.split('/').some((segment) => segment.startsWith('.'));
};

/** False for paths that could leave the vault root; the server list is untrusted input. */
const isSafePath = (path: string): boolean =>
  !path.includes('\\') &&
  !path.includes('\0') &&
  path.split('/').every((segment) => segment !== '' && segment !== '.' && segment !== '..');

/** Equal for names that macOS, Windows and Android storage treat as the same file. */
const foldPath = (path: string): string => path.normalize('NFC').toLowerCase();

/** What a decoder puts in place of bytes that are not valid UTF-8. */
const REPLACEMENT_CHARACTER = '\uFFFD';

function isUtf8(bytes: Uint8Array): boolean {
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    return true;
  } catch {
    return false;
  }
}

const toBytes = (content: string | Uint8Array): Uint8Array =>
  typeof content === 'string' ? new TextEncoder().encode(content) : content;

/** Explains a failed request to the user. */
function describeRequestError(err: unknown): string {
  const reason = err instanceof Error ? err.message : String(err);
  const status = err instanceof SyncError ? err.status : undefined;
  if (status === undefined) return `The sync server cannot be reached (${reason}).`;
  if (status === 401 || status === 403) return 'The sync server rejected the token.';
  if (status < 400) return `${reason}. Is the server address correct?`;
  return `The sync server reported an error (${status}).`;
}

/** Names a few of the files that failed, with their reasons. */
function describeFailures(failed: SyncResult['failed']): string {
  const lines = failed
    .slice(0, 3)
    .map(({ path, error }) => `${path}: ${error instanceof Error ? error.message : String(error)}`);
  if (failed.length > lines.length) lines.push('…');
  return `${failed.length} file(s) could not be synced.\n${lines.join('\n')}`;
}

/** Thrown inside a pass once {@link SyncEngine.stop} was called. */
class StoppedError extends Error {}

/** Wraps an object so that every method call first runs `check`. */
function guarded<T extends object>(target: T, check: () => void): T {
  return new Proxy(target, {
    get(obj, key) {
      const value: unknown = Reflect.get(obj, key);
      if (typeof value !== 'function') return value;
      return (...args: unknown[]): unknown => {
        check();
        return value.apply(obj, args);
      };
    },
  });
}

/** One version of a file: its content plus the matching ETag. */
interface Version<T> {
  content: T;
  etag: string;
}

/** Access to both sides of a file; text and attachments differ only in this. */
interface FileIO<T> {
  readLocal(path: string): Promise<Version<T>>;
  /** Rejects if the local file is no longer `expected` (null: absent). */
  writeLocal(path: string, content: T, expected?: T | null): Promise<void>;
  /** `listedEtag` is used to verify the download if a proxy dropped the ETag header. */
  fetch(path: string, listedEtag?: string): Promise<Version<T>>;
  /** Resolves with the server's version when the upload was rejected as a conflict. */
  push(
    path: string,
    content: T,
    ifMatch?: string,
  ): Promise<{ ok: true; etag: string } | { ok: false; server: Version<T> }>;
  /** Keeps the local version as a conflict copy and puts the server version in its place. */
  conflict(path: string, local: T, server: T, result: SyncResult): Promise<void>;
}

interface PlannedDeletes {
  local: Set<string>;
  remote: Set<string>;
}

/**
 * Bidirectional sync engine for the bundled server (ADR-0009, M7).
 *
 * Per-file three-way reconciliation using a persisted last-acknowledged ETag:
 *   - local changed only        → PUSH
 *   - server changed only       → PULL
 *   - both changed              → CONFLICT (server onto primary, local → conflict copy)
 *   - new local / new server    → PUSH / PULL
 *   - deleted on one side       → propagate delete, unless the other side was edited
 * No automatic merge; conflicts route into the existing M5 resolution UI.
 *
 * Safety rules:
 *   - a listing that fails or is incomplete aborts the pass, and a mass deletion is
 *     held back (see {@link resolveHeldDeletes});
 *   - a local file is only overwritten or deleted while its content still hashes to
 *     the last synced ETag, checked right before the write;
 *   - one failing file never keeps the others from syncing.
 */
export class SyncEngine {
  private current: Promise<SyncResult> | null = null;
  private stopped = false;
  /** Set of held-back deletions the app was last told about. */
  private notifiedHeld = '';
  private lastHeld: HeldDeletes | null = null;
  /** Answers from {@link resolveHeldDeletes}, consumed by the next pass. */
  private approvedDeletes = new Set<string>();
  private pathsToRestore: string[] = [];

  /** True while a local change is not covered by the last or the running pass. */
  private unsynced = false;
  private lastStatus: SyncStatus | null = null;
  /** Modification times from the last listing, and etags known to belong to one. */
  private mtimes = new Map<string, number>();
  private readonly hashed = new Map<string, { mtime: number; etag: string }>();

  private readonly fs: SyncFS;
  private readonly client: SyncTransport;

  constructor(private readonly deps: SyncDeps) {
    const check = (): void => {
      if (this.stopped) throw new StoppedError('sync stopped');
    };
    this.fs = guarded(deps.fs, check);
    this.client = guarded(deps.client, check);
  }

  private shouldSync(path: string): boolean {
    return isSafePath(path) && (this.deps.shouldSync ?? defaultShouldSync)(path);
  }

  /**
   * Walks the vault and returns the syncable files. Listing errors propagate: files
   * missing from an incomplete listing would look deleted.
   */
  private async listLocalFiles(): Promise<Set<string>> {
    const out = new Set<string>();
    this.mtimes = new Map();
    const walk = async (dir: string): Promise<void> => {
      for (const ent of await this.fs.listDirectory(dir)) {
        const base = ent.path.split('/').pop() ?? ent.path;
        if (base.startsWith('.')) continue; // skip dotfiles + .meta
        if (ent.isDirectory) {
          await walk(ent.path);
        } else if (this.shouldSync(ent.path)) {
          out.add(ent.path);
          if (ent.mtime !== undefined) this.mtimes.set(ent.path, ent.mtime);
        }
      }
    };
    await walk('');
    return out;
  }

  /**
   * Runs a single sync pass. While one is running, its result is returned instead.
   * With `remind`, a mass deletion that is still held back is reported again.
   */
  syncOnce(options: { remind?: boolean } = {}): Promise<SyncResult> {
    if (options.remind) this.notifiedHeld = '';
    this.current ??= this.runPass().finally(() => {
      this.current = null;
    });
    return this.current;
  }

  /** The app changed a file of the vault (`path`: only this one). */
  noteLocalChange(path?: string): void {
    this.unsynced = true;
    if (path === undefined) this.hashed.clear();
    else this.hashed.delete(path);
    // Not "synced" any more. An error stays visible until a pass has succeeded.
    if (this.lastStatus === 'synced') this.report('syncing');
  }

  /**
   * Syncs the changes noted so far. A running pass may have read older versions, so this
   * waits for it and then runs another one, unless there is nothing left to do.
   */
  async syncChanges(run: () => Promise<unknown> = () => this.syncOnce()): Promise<void> {
    await this.current;
    if (this.unsynced && !this.stopped) await run();
  }

  /**
   * Stops this engine for good. A running pass makes no further file or server
   * access and its requests are cancelled, so the vault may be switched right away.
   */
  stop(): void {
    this.stopped = true;
    this.deps.client.abort?.();
  }

  /**
   * Answers a held-back mass deletion and syncs again: 'delete' carries it out,
   * 'restore' forgets the files were ever synced, which copies them back to the
   * side they are missing from. Pass the set the user was asked about as `held`: more
   * files may have gone missing since, and those must not be deleted unseen.
   */
  async resolveHeldDeletes(
    action: 'delete' | 'restore',
    held: HeldDeletes | null = this.lastHeld,
  ): Promise<void> {
    await this.current;
    if (!held || !this.lastHeld || this.stopped) return;
    const paths = [...held.local, ...held.remote];
    this.lastHeld = null;
    this.notifiedHeld = '';
    if (action === 'delete') this.approvedDeletes = new Set(paths);
    else this.pathsToRestore = paths;
    await this.syncOnce();
  }

  /** Status callbacks reach into the UI; a failure there must not affect syncing. */
  private report(status: SyncStatus, info: Omit<SyncReport, 'status'> = {}): void {
    if (this.stopped) return;
    this.lastStatus = status;
    try {
      this.deps.onStatus(status, info);
    } catch {
      /* ignore */
    }
  }

  private async runPass(): Promise<SyncResult> {
    const result: SyncResult = {
      pushed: [],
      pulled: [],
      conflicted: [],
      deletedLocal: [],
      deletedRemote: [],
      failed: [],
      attachmentCopies: [],
      status: 'synced',
    };
    const { cache } = this.deps;
    this.unsynced = false;
    this.report('syncing');

    try {
      await cache.load();
      for (const path of this.pathsToRestore) cache.delete(path);
      this.pathsToRestore = [];
      try {
        result.status = await this.reconcileAll(result);
      } finally {
        // Also after a failure, so the work done so far is remembered.
        await cache.persist();
      }
    } catch (err) {
      result.status = 'error';
      result.detail = `Sync failed: ${err instanceof Error ? err.message : String(err)}`;
    }
    if (result.status === 'synced') {
      // A file changed during the pass is not on the server yet; another pass follows.
      this.report(this.unsynced ? 'syncing' : 'synced');
    } else {
      this.report(result.status, { detail: result.detail, heldDeletes: result.heldDeletes });
    }
    return result;
  }

  private async reconcileAll(result: SyncResult): Promise<SyncStatus> {
    const { cache } = this.deps;
    let serverList: ServerFileEntry[];
    try {
      serverList = await this.client.listFiles();
    } catch (err) {
      result.detail = describeRequestError(err);
      return err instanceof SyncError && err.status ? 'error' : this.unreachableStatus();
    }
    const local = await this.listLocalFiles();
    const server = new Map(
      serverList.filter((e) => this.shouldSync(e.path)).map((e) => [e.path, e]),
    );

    const failed = new Set<string>();
    const planned = await this.planDeletes(server, local, (path, error) => {
      failed.add(path);
      result.failed.push({ path, error });
    });
    const held = await this.checkMassDelete(planned, server, local);
    if (held) {
      result.heldDeletes = held;
      result.detail =
        `Sync is paused: it would delete ${held.local.length + held.remote.length} file(s), ` +
        'an unusually large part of your notes.';
      return 'error';
    }

    // Both listings are complete, so an entry on neither side is a settled delete.
    // Keeping it would make a later file of that name look deleted.
    for (const path of cache.keys()) {
      if (!server.has(path) && !local.has(path)) cache.delete(path);
    }

    for (const path of this.inOrder(server, local, planned)) {
      if (failed.has(path)) continue;
      const s = server.get(path);
      try {
        if (path.endsWith('.md')) {
          await this.reconcile(this.noteIO, path, s, local.has(path), planned, result);
        } else {
          await this.reconcile(this.binaryIO, path, s, local.has(path), planned, result);
        }
      } catch (error) {
        if (error instanceof StoppedError) return 'error';
        result.failed.push({ path, error });
        const abort = await this.abortStatus(error);
        if (abort) {
          result.detail = describeRequestError(error);
          return abort;
        }
      }
    }
    if (result.failed.length > 0) {
      result.detail = describeFailures(result.failed);
      return 'error';
    }
    return result.conflicted.length > 0 ? 'error' : 'synced';
  }

  /** Requirements: hollow red means "no network connection", solid red "server unreachable". */
  private unreachableStatus(): SyncStatus {
    return this.deps.isOnline?.() === false ? 'offline' : 'error';
  }

  /**
   * All paths, starting with deletions whose name differs from another path only in
   * case. That is a rename (note.md -> Note.md): on a case-insensitive file system both
   * names are one file, so deleting the old name last would delete the renamed file.
   */
  private inOrder(
    server: Map<string, ServerFileEntry>,
    local: Set<string>,
    planned: PlannedDeletes,
  ): string[] {
    const paths = [...new Set([...server.keys(), ...local])];
    const spellings = new Map<string, number>();
    for (const p of paths) spellings.set(foldPath(p), (spellings.get(foldPath(p)) ?? 0) + 1);
    const first = (p: string): boolean =>
      (planned.local.has(p) || planned.remote.has(p)) && spellings.get(foldPath(p))! > 1;
    return [...paths.filter(first), ...paths.filter((p) => !first(p))];
  }

  /**
   * Whether a file exists under exactly this name. 'alias': only a differently spelled
   * name exists, which exists() also accepts on a case-insensitive file system.
   */
  private async lookup(path: string): Promise<'present' | 'absent' | 'alias'> {
    if (!(await this.fs.exists(path))) return 'absent';
    const segments = path.split('/');
    for (let i = 0; i < segments.length; i++) {
      const wanted = segments.slice(0, i + 1).join('/');
      const entries = await this.fs.listDirectory(segments.slice(0, i).join('/'));
      if (entries.some((e) => e.path === wanted)) continue;
      return entries.some((e) => foldPath(e.path) === foldPath(wanted)) ? 'alias' : 'absent';
    }
    return 'present';
  }

  /** The status to end the pass with when no other file can succeed either, else null. */
  private async abortStatus(error: unknown): Promise<SyncStatus | null> {
    if (!(error instanceof SyncError)) return null;
    if (error.status === 401 || error.status === 403) return 'error';
    if (error.status !== undefined) return null;
    // No response: either the connection is gone, or just this transfer broke.
    try {
      await this.client.health();
      return null;
    } catch {
      return this.unreachableStatus();
    }
  }

  // ── Deletions ─────────────────────────────────────────────────────────

  /**
   * Finds files that were deleted on one side and are unchanged on the other.
   * Edited files are left out: an edit beats a delete.
   */
  private async planDeletes(
    server: Map<string, ServerFileEntry>,
    local: Set<string>,
    onFailure: (path: string, error: unknown) => void,
  ): Promise<PlannedDeletes> {
    const planned: PlannedDeletes = { local: new Set(), remote: new Set() };
    for (const path of this.deps.cache.keys()) {
      const known = this.deps.cache.get(path);
      const s = server.get(path);
      if (s && !local.has(path)) {
        if (s.etag === known) planned.remote.add(path);
      } else if (!s && local.has(path)) {
        // An empty server is held back below in any case; skip hashing the vault.
        if (server.size === 0) {
          planned.local.add(path);
          continue;
        }
        try {
          if ((await this.localEtag(path)) === known) planned.local.add(path);
        } catch (error) {
          if (error instanceof StoppedError) throw error;
          onFailure(path, error);
        }
      }
    }
    return planned;
  }

  /**
   * Returns the planned deletions if they look like a lost vault rather than like
   * the user's doing: one side is completely empty, or more than MASS_DELETE_MIN
   * files and more than half of all synced files would go. Files that were only moved
   * to another folder are not counted.
   */
  private async checkMassDelete(
    planned: PlannedDeletes,
    server: Map<string, ServerFileEntry>,
    local: Set<string>,
  ): Promise<HeldDeletes | null> {
    let paths = [...planned.local, ...planned.remote];
    const synced = this.deps.cache.keys().filter((p) => server.has(p) || local.has(p)).length;
    const tooMany = (): boolean =>
      paths.length > MASS_DELETE_MIN && paths.length * 2 > synced;
    const sideEmpty =
      (server.size === 0 && planned.local.size > 0) ||
      (local.size === 0 && planned.remote.size > 0);
    if (!sideEmpty && tooMany()) {
      const moved = await this.findMoved(planned, server, local);
      paths = paths.filter((p) => !moved.has(p));
    }
    const suspicious = sideEmpty || tooMany();
    const approved = this.approvedDeletes;
    this.approvedDeletes = new Set();
    if (!suspicious || paths.every((p) => approved.has(p))) {
      this.lastHeld = null;
      this.notifiedHeld = '';
      return null;
    }

    const counted = new Set(paths);
    const held: HeldDeletes = {
      local: [...planned.local].filter((p) => counted.has(p)),
      remote: [...planned.remote].filter((p) => counted.has(p)),
    };
    this.lastHeld = held;
    const signature = JSON.stringify([held.local.slice().sort(), held.remote.slice().sort()]);
    if (signature !== this.notifiedHeld && !this.stopped) {
      this.notifiedHeld = signature;
      try {
        this.deps.onHeldDeletes?.(held);
      } catch {
        /* ignore */
      }
    }
    return held;
  }

  /**
   * Planned deletions whose file turned up elsewhere on the same side, as after moving notes
   * to another folder: a new file with the same content, or a note with the same name,
   * because moving rewrites its relative links. Each new file accounts for one deletion.
   */
  private async findMoved(
    planned: PlannedDeletes,
    server: Map<string, ServerFileEntry>,
    local: Set<string>,
  ): Promise<Set<string>> {
    const { cache } = this.deps;
    const moved = new Set<string>();
    const match = async (
      gone: Set<string>,
      arrived: string[],
      etagOf: (path: string) => Promise<string | undefined>,
    ): Promise<void> => {
      if (gone.size === 0) return;
      const byKey = new Map<string, string[]>();
      const add = (key: string, path: string): void => {
        byKey.set(key, [...(byKey.get(key) ?? []), path]);
      };
      const nameOf = (path: string): string | undefined =>
        path.endsWith('.md') ? `name:${path.split('/').pop()}` : undefined;
      for (const path of arrived) {
        const etag = await etagOf(path);
        if (etag) add(`etag:${etag}`, path);
        const name = nameOf(path);
        if (name) add(name, path);
      }
      const used = new Set<string>();
      for (const path of gone) {
        const keys = [`etag:${cache.get(path)}`, nameOf(path)];
        const found = keys
          .flatMap((key) => (key && byKey.get(key)) || [])
          .find((candidate) => !used.has(candidate));
        if (!found) continue;
        used.add(found);
        moved.add(path);
      }
    };
    const isNew = (path: string): boolean => cache.get(path) === undefined;
    await match(
      planned.remote,
      [...local].filter((p) => !server.has(p) && isNew(p)),
      async (path) => {
        try {
          return await this.localEtag(path);
        } catch (error) {
          if (error instanceof StoppedError) throw error;
          return undefined; // not readable, so it accounts for nothing by content
        }
      },
    );
    await match(
      planned.local,
      [...server.keys()].filter((p) => !local.has(p) && isNew(p)),
      async (path) => server.get(path)?.etag,
    );
    return moved;
  }

  private async localEtag(path: string): Promise<string> {
    const io: FileIO<unknown> = path.endsWith('.md') ? this.noteIO : this.binaryIO;
    return (await io.readLocal(path)).etag;
  }

  // ── Per-file reconciliation ───────────────────────────────────────────

  private async reconcile<T>(
    io: FileIO<T>,
    path: string,
    s: ServerFileEntry | undefined,
    hasLocal: boolean,
    planned: PlannedDeletes,
    result: SyncResult,
  ): Promise<void> {
    const { cache } = this.deps;
    const known = cache.get(path);

    // ── Both exist ────────────────────────────────────────────────────
    if (s && hasLocal) {
      const mtime = this.mtimes.get(path);
      const hashed = this.hashed.get(path);
      if (hashed && hashed.mtime === mtime && hashed.etag === s.etag) {
        cache.set(path, s.etag);
        return;
      }
      const readAt = Date.now();
      const local = await io.readLocal(path);
      if (mtime !== undefined && readAt - mtime > MTIME_SETTLED_MS) {
        this.hashed.set(path, { mtime, etag: local.etag });
      }
      if (local.etag === s.etag) {
        cache.set(path, s.etag);
      } else if (known !== undefined && s.etag === known) {
        await this.push(io, path, local, known, result);
      } else {
        // Server changed. applyServer turns this into a conflict if local changed too.
        await this.applyServer(io, path, await io.fetch(path, s.etag), true, result);
      }
      return;
    }

    // ── Server only ───────────────────────────────────────────────────
    if (s) {
      if (planned.remote.has(path)) {
        await this.deleteRemote(io, path, s.etag, result);
      } else {
        // New on the server, or edited there after we deleted it.
        await this.applyServer(io, path, await io.fetch(path, s.etag), false, result);
      }
      return;
    }

    // ── Local only ────────────────────────────────────────────────────
    if (!(await this.fs.exists(path))) return; // deleted since the listing
    const local = await io.readLocal(path);
    if (known !== undefined && local.etag === known) {
      if (!planned.local.has(path)) return; // not checked by the guard; next pass
      await this.fs.deleteFile(path, typeof local.content === 'string' ? local.content : undefined);
      cache.delete(path);
      result.deletedLocal.push(path);
      if (!this.stopped) await this.deps.onLocalDelete?.(path);
    } else {
      // New, or edited here after the server deleted it.
      await this.push(io, path, local, undefined, result);
    }
  }

  private async push<T>(
    io: FileIO<T>,
    path: string,
    local: Version<T>,
    ifMatch: string | undefined,
    result: SyncResult,
  ): Promise<void> {
    const res = await io.push(path, local.content, ifMatch);
    if (res.ok) {
      this.deps.cache.set(path, res.etag);
      result.pushed.push(path);
    } else {
      // Server advanced underneath us.
      await this.applyServer(io, path, res.server, true, result);
    }
  }

  private async deleteRemote<T>(
    io: FileIO<T>,
    path: string,
    etag: string,
    result: SyncResult,
  ): Promise<void> {
    if ((await this.lookup(path)) === 'present') return; // recreated since the listing; next pass
    try {
      await this.client.deleteFile(path, etag);
    } catch (err) {
      if (!(err instanceof SyncError) || err.status !== 409) throw err;
      // Edited on the server in the meantime: the edit wins.
      await this.applyServer(io, path, await io.fetch(path), false, result);
      return;
    }
    this.deps.cache.delete(path);
    result.deletedRemote.push(path);
  }

  /**
   * Puts a downloaded version in place. The local file is read again here because it
   * may have been edited during the download; unless it still is the last synced
   * version, it is kept as a conflict copy.
   */
  private async applyServer<T>(
    io: FileIO<T>,
    path: string,
    server: Version<T>,
    hadLocal: boolean,
    result: SyncResult,
  ): Promise<void> {
    const { cache, onLocalWrite } = this.deps;
    const found = hadLocal ? await this.fs.exists(path) : await this.lookup(path);
    const local = found && found !== 'absent' ? await io.readLocal(path) : null;
    // Gone, or just not readable right now? The next pass will know.
    if (hadLocal && !local) throw new Error(`${path}: local file vanished during the pass`);
    if (found === 'alias') {
      if (local?.etag === server.etag) return;
      throw new Error(`${path}: another file has the same name in different case`);
    }
    if (local?.etag === server.etag) {
      cache.set(path, server.etag);
      return;
    }
    if (local && local.etag !== cache.get(path)) {
      await io.conflict(path, local.content, server.content, result);
      cache.set(path, server.etag);
      return;
    }
    await io.writeLocal(path, server.content, local ? local.content : null);
    cache.set(path, server.etag);
    result.pulled.push(path);
    if (!this.stopped) {
      await onLocalWrite?.(path, typeof server.content === 'string' ? server.content : '');
    }
  }

  /** Rejects a download that does not match its ETag or has none (e.g. truncated, login page). */
  private verified<T>(path: string, content: T, actual: string, expected: string): Version<T> {
    if (expected !== actual) {
      throw new Error(`${path}: downloaded content does not match its ETag`);
    }
    return { content, etag: actual };
  }

  /**
   * Notes: UTF-8 text; conflicts go to the M5 resolution UI. A note in another encoding is
   * carried as bytes like an attachment, because decoding would replace its characters.
   */
  private readonly noteIO: FileIO<string | Uint8Array> = {
    readLocal: async (path) => {
      const content = await this.fs.readFile(path);
      if (content.includes(REPLACEMENT_CHARACTER)) {
        const local = await this.binaryIO.readLocal(path);
        if (!isUtf8(local.content)) return local;
      }
      return { content, etag: await this.deps.hash(content) };
    },
    writeLocal: (path, content, expected) =>
      typeof content === 'string' && !(expected instanceof Uint8Array)
        ? this.fs.writeFile(path, content, expected)
        : this.binaryIO.writeLocal(path, toBytes(content)),
    fetch: async (path, listedEtag = '') => {
      const { content, etag } = await this.client.getFile(path);
      const actual = await this.deps.hash(content);
      if (actual !== (etag || listedEtag) && content.includes(REPLACEMENT_CHARACTER)) {
        const server = await this.binaryIO.fetch(path, listedEtag);
        if (!isUtf8(server.content)) return server;
      }
      return this.verified(path, content, actual, etag || listedEtag);
    },
    push: async (path, content, ifMatch) => {
      if (typeof content !== 'string') {
        const res = await this.client.putBinary(path, content, ifMatch);
        return res.ok ? res : { ok: false, server: await this.noteIO.fetch(path) };
      }
      const res = await this.client.putFile(path, content, ifMatch);
      if (res.ok) return res;
      const actual = await this.deps.hash(res.serverContent);
      if (actual !== res.etag && res.serverContent.includes(REPLACEMENT_CHARACTER)) {
        return { ok: false, server: await this.noteIO.fetch(path) };
      }
      return { ok: false, server: this.verified(path, res.serverContent, actual, res.etag) };
    },
    conflict: async (path, local, server, result) => {
      if (this.stopped) throw new StoppedError('sync stopped');
      if (typeof server !== 'string' || typeof local !== 'string') {
        return this.binaryIO.conflict(path, toBytes(local), toBytes(server), result);
      }
      await this.deps.onConflict(path, server);
      result.conflicted.push(path);
    },
  };

  /**
   * Attachments: raw bytes, ferried as base64 across the string-only VaultFS boundary.
   * A merge is meaningless for an image or PDF, so a conflict does not go to the
   * resolution UI: the server version wins and the local one stays as a conflict copy.
   */
  private readonly binaryIO: FileIO<Uint8Array> = {
    readLocal: async (path) => {
      const content = base64ToBytes(await this.fs.readBinaryFile(path));
      return { content, etag: await sha256Hex16Bytes(content) };
    },
    writeLocal: (path, content) => this.fs.writeBinaryFile(path, bytesToBase64(content)),
    fetch: async (path, listedEtag = '') => {
      const { bytes, etag } = await this.client.getBinary(path);
      return this.verified(path, bytes, await sha256Hex16Bytes(bytes), etag || listedEtag);
    },
    push: async (path, content, ifMatch) => {
      const res = await this.client.putBinary(path, content, ifMatch);
      return res.ok ? res : { ok: false, server: await this.binaryIO.fetch(path) };
    },
    conflict: async (path, local, server, result) => {
      const copy = await freeConflictPath(path, new Date().toISOString(), (p) =>
        this.fs.exists(p),
      );
      await this.binaryIO.writeLocal(copy, local);
      result.attachmentCopies.push(copy);
      await this.binaryIO.writeLocal(path, server);
      result.pulled.push(path);
      if (!this.stopped) await this.deps.onLocalWrite?.(path, '');
    },
  };
}
