import { dialog } from 'electron';
import type { MessageBoxOptions } from 'electron';
import { IPC, sha256Hex16 } from '@notes-app/common';
import type { SyncSettings, SyncStatus } from '@notes-app/common';
import { SyncClient, SyncEngine } from '@notes-app/sync';
import type { HeldDeletes, SyncFS } from '@notes-app/sync';
import { atomicWrite, createConflictFromExternal as createConflictFromExternalOp } from '@notes-app/vault';
import type { VaultOpsContext } from '@notes-app/vault';
import { FileEtagCache } from './etagCacheStore.js';
import { getMainWindow, sendToRenderer } from './mainWindow.js';

const POLL_INTERVAL_MS = 60_000;

let engine: SyncEngine | null = null;
let timer: ReturnType<typeof setInterval> | null = null;

export interface StartSyncDeps {
  config: SyncSettings;
  ctx: VaultOpsContext;
  vaultPath: string;
}

/** Stops any running poll loop and clears the engine. */
export function stopSync(): void {
  if (timer) clearInterval(timer);
  timer = null;
  engine?.stop();
  engine = null;
}

/**
 * Starts server-mode sync for the open vault (M7). No-op unless syncMode is
 * 'server' with a URL + token. Runs an immediate pass then polls every 60s.
 */
export function startSync(deps: StartSyncDeps): void {
  stopSync();
  const { config, ctx, vaultPath } = deps;
  if (config.syncMode !== 'server' || !config.serverUrl || !config.syncToken) return;

  const vaultFS = ctx.vaultFS;
  const client = new SyncClient(config.serverUrl, config.syncToken);

  // Wrap the vault FS so engine writes are attributed as self-writes (suppresses
  // the chokidar echo that would otherwise look like an external change).
  const fs: SyncFS = {
    readFile: (p) => vaultFS.readFile(p),
    writeFile: async (p, c) => {
      ctx.onDidWrite?.(p, c);
      await atomicWrite(vaultFS, p, c);
    },
    deleteFile: (p) => vaultFS.deleteFile(p),
    listDirectory: (p) => vaultFS.listDirectory(p),
    exists: (p) => vaultFS.exists(p),
    readBinaryFile: (p) => vaultFS.readBinaryFile(p),
    writeBinaryFile: async (p, b64) => {
      // Skip onDidWrite for binaries: the watcher's self-write check reads the
      // file as UTF-8 and sha1s it, which can never match a base64 attribution.
      // A spurious "external change" echo on a binary is harmless — the next
      // sync pass sees local etag == server etag and no-ops (no text conflict).
      await vaultFS.writeBinaryFile(p, b64);
    },
  };

  const created = new SyncEngine({
    client,
    fs,
    cache: new FileEtagCache(vaultPath, config.serverUrl),
    hash: sha256Hex16,
    onStatus: (status: SyncStatus) => sendToRenderer(IPC.SYNC_STATUS_CHANGED, status),
    onConflict: async (path, serverContent) => {
      // Snapshot the current local version into a conflict copy (reuses M5),
      // then write the server version onto the primary path.
      const record = await createConflictFromExternalOp(ctx, path, new Date().toISOString());
      ctx.onDidWrite?.(path, serverContent);
      await atomicWrite(vaultFS, path, serverContent);
      const rec = await ctx.index.addOrRefresh(vaultFS, path);
      sendToRenderer(IPC.VAULT_CONFLICT_DETECTED, record);
      sendToRenderer(IPC.VAULT_FILE_CHANGED, {
        event: 'change',
        relativePath: path,
        record: rec,
        selfWrite: false,
      });
    },
    // selfWrite: false, because for an open editor a pulled version is a foreign
    // edit. The later watcher echo is still recognised through onDidWrite.
    onLocalWrite: async (path) => {
      if (!path.endsWith('.md')) return; // attachments are not indexed
      const rec = await ctx.index.addOrRefresh(vaultFS, path);
      sendToRenderer(IPC.VAULT_FILE_CHANGED, {
        event: 'change',
        relativePath: path,
        record: rec,
        selfWrite: false,
      });
    },
    onLocalDelete: async (path) => {
      ctx.index.removeByPath(path);
      sendToRenderer(IPC.VAULT_FILE_CHANGED, { event: 'unlink', relativePath: path });
    },
    onHeldDeletes: (held) => void askAboutHeldDeletes(created, held),
  });
  engine = created;

  void engine.syncOnce();
  timer = setInterval(() => {
    void engine?.syncOnce();
  }, POLL_INTERVAL_MS);
}

/** Engine whose question is on screen; a second dialog on top would only confuse. */
let asking: SyncEngine | null = null;

/**
 * Tells the user that a sync pass wanted to delete most of the vault. Until this is
 * answered nothing is deleted and sync stays paused with a red status dot.
 */
async function askAboutHeldDeletes(target: SyncEngine, held: HeldDeletes): Promise<void> {
  if (asking === target) return;
  const parts = [
    held.local.length > 0 && `${held.local.length} file(s) in this vault, missing on the server`,
    held.remote.length > 0 && `${held.remote.length} file(s) on the server, missing in this vault`,
  ].filter(Boolean);
  const options: MessageBoxOptions = {
    type: 'warning',
    title: 'Sync paused',
    message: 'Sync would delete an unusually large part of your notes.',
    detail:
      `Affected: ${parts.join(' and ')}.\n\n` +
      'If you did not delete them yourself, check the server and the vault folder first. ' +
      '"Restore files" copies them back to the side they are missing from.',
    buttons: ['Decide later', 'Restore files', 'Delete files'],
    defaultId: 0,
    cancelId: 0,
    noLink: true,
  };
  const win = getMainWindow();
  asking = target;
  let response: number;
  try {
    ({ response } = await (win
      ? dialog.showMessageBox(win, options)
      : dialog.showMessageBox(options)));
  } finally {
    if (asking === target) asking = null;
  }
  if (response === 1) await target.resolveHeldDeletes('restore', held);
  if (response === 2) await target.resolveHeldDeletes('delete', held);
}

/** Runs an immediate sync pass (force-sync button / SYNC_FORCE_SYNC). */
export async function forceSync(): Promise<void> {
  await engine?.syncOnce({ remind: true });
}

/** Tests a server URL + token by hitting /api/health. */
export async function testConnection(
  url: string,
  token: string,
): Promise<{ ok: boolean; version?: string; error?: string }> {
  try {
    const res = await new SyncClient(url, token).health();
    return { ok: res.ok, version: res.version };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}
