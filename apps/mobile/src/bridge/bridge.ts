import { Capacitor } from '@capacitor/core';
import { App } from '@capacitor/app';
import {
  acceptServerVersion,
  buildVaultIndex,
  writeNote,
  createNote,
  createFolder,
  moveNote,
  listEmptyFolders,
  renameNote,
  updateFrontmatter,
  deleteNote,
  deleteSyncedFile,
  forgetDeletedNote,
  saveImage,
  readImage,
  resolveConflict,
  createConflictFromExternal,
  scanExistingConflicts,
  writeSyncedNote,
  type VaultIndex,
  type VaultOpsContext,
  type VaultFS,
} from '@notes-app/vault';
import type { NoteRecord, SyncReport, SyncSettings } from '@notes-app/common';
import {
  base64ToBytes,
  encodeLinkPath,
  isAndroidFileLink,
  relativeTo,
  resolveLinkTarget,
  sha1Hex,
  sha256Hex16,
} from '@notes-app/common';
import {
  ChangeTrigger,
  SyncClient,
  SyncEngine,
  InMemoryEtagCache,
  androidUrlProblem,
  etagCacheScope,
} from '@notes-app/sync';
import type { HeldDeletes, SyncFS } from '@notes-app/sync';
import { ZipImportSource, prepareImport, writeImport } from '@notes-app/import';
import type { ImportSummary } from '@notes-app/import';
import { WebVaultFS } from '../fs/WebVaultFS.js';
import { CapacitorVaultFS, NativeVaultPlugin } from '../fs/CapacitorVaultFS.js';
import { watchVaultByPoll, type CapacitorWatcher } from '../fs/CapacitorWatcher.js';
import { resolveOpenedFile, textOf, titleOf } from './openedFile.js';
import type { OpenedFile } from './openedFile.js';
import { pathInFolder } from './safUri.js';
import { readRecentVaults, rememberVault } from './recentVaults.js';
import {
  NativeEtagCache,
  configureNativeSync,
  registerSyncHandoff,
  stopNativeSync,
} from './nativeSync.js';

/** The SAF tree URI of the currently open vault, captured on vault:open (native only). */
let currentVaultUri: string | null = null;

/** Identifies the open vault in the ETag cache: SAF tree URI (native) or database name (web). */
let currentVaultKey: string | null = null;

interface FileChangedEvent {
  event: 'add' | 'change' | 'unlink';
  relativePath: string;
  record?: NoteRecord;
  selfWrite?: boolean;
}

// ---------------------------------------------------------------------------
// Demo seed content (shown on first boot in the browser dev build only)
// ---------------------------------------------------------------------------

const now = new Date().toISOString();

const DEMO_NOTES: Record<string, string> = {
  'Welcome.md': `---
id: demo-welcome
tags: []
created: "${now}"
modified: "${now}"
---
# Welcome

This is your personal notes vault. Everything you write is stored in your browser's IndexedDB and persists across reloads.

## Getting started

- Press **⌘K / Ctrl+K** to open the command palette
- Press **?** to see all keyboard shortcuts
- Try creating a new note with the **+** button in the sidebar

## Links between notes

You can link notes using \`[[\` syntax. For example:
- Check out [[Ideas]] for inspiration
- See [[Tasks]] for what's next

Hover over a link to peek at the note. Click an unresolved link to create it.
`,
  'Ideas.md': `---
id: demo-ideas
tags: [inspiration]
created: "${now}"
modified: "${now}"
---
# Ideas

A place to collect ideas before they disappear.

- Build a [[Tasks]] tracker inside these notes
- Explore the graph view (⌘G) to see how notes connect
- Use \`#tags\` in the frontmatter panel to organise notes by topic
`,
  'Tasks.md': `---
id: demo-tasks
tags: [productivity]
created: "${now}"
modified: "${now}"
---
# Tasks

Things to do:

- [ ] Explore the [[Welcome]] note
- [ ] Create a note about your current project
- [ ] Try the graph view (⌘G / Ctrl+G)
- [ ] Check out the backlinks panel on any note

**Tip:** Use the command palette (⌘K) to search across all notes.
`,
  'Shortcuts.md': `---
id: demo-shortcuts
tags: [help]
created: "${now}"
modified: "${now}"
---
# Shortcuts

See the full list by pressing **?** anywhere outside the editor.

## Essential shortcuts

| Action | Shortcut |
|--------|----------|
| Command palette | ⌘K / Ctrl+K |
| Graph view | ⌘G / Ctrl+G |
| All shortcuts | ? |
| Bold | ⌘B |
| Italic | ⌘I |

This note is linked from [[Welcome]].
`,
};

// ---------------------------------------------------------------------------
// Module state (mirrors vaultManager.ts structure)
// ---------------------------------------------------------------------------

let vaultFS: VaultFS | null = null;
let index: VaultIndex | null = null;
/** Active poll watcher (native only). Closed and replaced on each vault:open. */
let watcher: CapacitorWatcher | null = null;
/**
 * Self-write SHA-1 registry — mirrors vaultManager.ts `selfWriteHashes`.
 * Populated by VaultOpsContext.onDidWrite; read by CapacitorWatcher to
 * suppress echoes of the app's own mutations.
 */
const selfWriteHashes = new Map<string, string>();

// Registered event handlers: channel → Set of handler functions
const listeners = new Map<string, Set<(...args: unknown[]) => void>>();

function emit(channel: string, payload: unknown): void {
  const handlers = listeners.get(channel);
  if (!handlers) return;
  for (const h of handlers) {
    h(payload);
  }
}

function getCtx(): VaultOpsContext {
  if (!vaultFS || !index) throw new Error('Vault not open');
  return {
    vaultFS,
    index,
    generateId: () => crypto.randomUUID(),
    // Record a SHA-1 of every app write so CapacitorWatcher can distinguish
    // own echoes from real external changes (e.g. Syncthing).
    onDidWrite: (relPath: string, content: string) => {
      selfWriteHashes.set(relPath, sha1Hex(content));
    },
  };
}

/**
 * After each mutating operation, synthesize a vault:fileChanged event so
 * AppShell keeps the sidebar / index in sync — same contract as the desktop.
 */
async function synthesizeChanged(
  relativePath: string,
  event: 'add' | 'change',
  record: NoteRecord,
): Promise<void> {
  const payload: FileChangedEvent = { event, relativePath, record, selfWrite: true };
  emit('vault:fileChanged', payload);
}

// ---------------------------------------------------------------------------
// Sync — server mode (M7), mirrors the desktop syncManager
// ---------------------------------------------------------------------------

/**
 * Prefix; followed by the vault. Two vaults must not share a server by accident: each would
 * receive the notes of the other one. The bare key was used by older versions.
 */
const SYNC_CONFIG_KEY = 'notes-app:syncConfig';
/** Prefix; followed by the vault + server scope. The bare key was used by older versions. */
const ETAG_CACHE_KEY = 'notes-app:etagCache';
const MOBILE_POLL_INTERVAL_MS = 60_000;

let syncEngine: SyncEngine | null = null;
let syncTimer: ReturnType<typeof setInterval> | null = null;
/** The running sync pass, so the hand-off to native can wait for it. */
let syncInFlight: { engine: SyncEngine; done: Promise<void> } | null = null;

/** Assigns the former shared sync settings to the vault that was used last. */
async function adoptSharedSyncConfig(openingKey: string): Promise<void> {
  try {
    const shared = localStorage.getItem(SYNC_CONFIG_KEY);
    if (!shared) return;
    let owner = Capacitor.isNativePlatform() ? readRecentVaults()[0]?.path : openingKey;
    // Before the list of vaults existed, only the native side knew the folder.
    owner ??= await savedFolder();
    const key = `${SYNC_CONFIG_KEY}:${owner ?? openingKey}`;
    if (!localStorage.getItem(key)) localStorage.setItem(key, shared);
    localStorage.removeItem(SYNC_CONFIG_KEY);
  } catch {
    // No storage: there are no settings either.
  }
}

async function savedFolder(): Promise<string | undefined> {
  try {
    return (await NativeVaultPlugin.getSavedFolder()).uri || undefined;
  } catch {
    return undefined; // none yet, or the permission was revoked
  }
}

/** Sync settings of the open vault. */
function readSyncConfig(): SyncSettings {
  try {
    const raw = localStorage.getItem(`${SYNC_CONFIG_KEY}:${currentVaultKey}`);
    if (raw) return JSON.parse(raw) as SyncSettings;
  } catch {
    /* ignore */
  }
  return { syncMode: 'syncthing' };
}

function writeSyncConfig(config: SyncSettings): void {
  try {
    localStorage.setItem(`${SYNC_CONFIG_KEY}:${currentVaultKey}`, JSON.stringify(config));
  } catch {
    /* ignore */
  }
}

/**
 * localStorage-backed ETag cache so server state survives app restarts. Stored per
 * vault and server: another vault must not inherit entries, or its missing files
 * would look deleted.
 */
class LocalStorageEtagCache extends InMemoryEtagCache {
  private readonly key: string;

  constructor(vaultKey: string, serverUrl: string) {
    super();
    this.key = `${ETAG_CACHE_KEY}:${etagCacheScope(vaultKey, serverUrl)}`;
  }

  override async load(): Promise<void> {
    try {
      const raw = localStorage.getItem(this.key);
      this.fromJSON(raw ? (JSON.parse(raw) as Record<string, string>) : {});
    } catch {
      this.fromJSON({});
    }
  }
  override async persist(): Promise<void> {
    try {
      localStorage.setItem(this.key, JSON.stringify(this.toJSON()));
      localStorage.removeItem(ETAG_CACHE_KEY);
    } catch {
      /* ignore */
    }
  }
}

/** Runs a sync pass, or joins the one that is running. Every pass must go through here. */
function runMobileSync(): Promise<void> {
  const engine = syncEngine;
  if (!engine) return Promise.resolve();
  if (syncInFlight?.engine === engine) return syncInFlight.done;
  return trackPass(engine, () => engine.syncOnce());
}

/**
 * Registers engine work as the running pass, so that the hand-off to native and a vault
 * switch wait for it. A pass of a replaced engine (config or vault changed) ends first.
 */
function trackPass(engine: SyncEngine, work: () => Promise<unknown>): Promise<void> {
  const previous = syncInFlight?.done;
  const pass = {
    engine,
    done: (async () => {
      await previous;
      if (engine === syncEngine) await work();
    })().finally(() => {
      if (syncInFlight === pass) syncInFlight = null;
    }),
  };
  syncInFlight = pass;
  return pass.done;
}

/** Syncs local changes soon. A running pass may have read older versions, so it ends first. */
const changes = new ChangeTrigger(async () => {
  await syncInFlight?.done;
  // Without a timer the app is in the background, where native owns the vault.
  if (syncTimer) await syncEngine?.syncChanges(runMobileSync);
});

/** The vault was changed here (path: a single file). No-op without a server. */
function noteLocalChange(path?: string): void {
  syncEngine?.noteLocalChange(path);
  // In the background the hand-off takes care of it, and so does the pass on return.
  if (syncEngine && syncTimer) changes.schedule();
}

const FLUSH_TIMEOUT_MS = 3_000;
let finishFlush: (() => void) | null = null;

/** Asks the UI to save pending edits. Resolves when it has, or after a short timeout. */
async function flushEditor(): Promise<void> {
  if (!listeners.get('app:flushRequest')?.size) return;
  await new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, FLUSH_TIMEOUT_MS);
    finishFlush = () => {
      clearTimeout(timer);
      resolve();
    };
    emit('app:flushRequest', undefined);
  });
}

async function pauseMobileSync(): Promise<void> {
  if (syncTimer) clearInterval(syncTimer);
  syncTimer = null;
  changes.cancel();
  // Text still in the editor must be on disk before native takes over.
  await flushEditor();
  await syncInFlight?.done;
}

function resumeMobileSync(): void {
  if (!syncEngine || syncTimer) return;
  void runMobileSync();
  syncTimer = setInterval(() => void runMobileSync(), MOBILE_POLL_INTERVAL_MS);
}

function stopMobileSync(): void {
  if (syncTimer) clearInterval(syncTimer);
  syncTimer = null;
  changes.cancel();
  syncEngine?.stop();
  syncEngine = null;
}

/**
 * Why a server URL is refused on Android, or null. The platform itself lets plain HTTP
 * pass (network_security_config.xml, allowMixedContent), as it cannot tell private
 * addresses apart, so nothing may connect without this check.
 */
function unsupportedServerUrl(url: string): string | null {
  return Capacitor.isNativePlatform() ? androidUrlProblem(url) : null;
}

/** Forwards the settings to background sync; one that is refused here is off there, too. */
function forwardSyncConfig(config: SyncSettings): void {
  const refused = !!config.serverUrl && unsupportedServerUrl(config.serverUrl) !== null;
  void configureNativeSync(refused ? { syncMode: 'none' } : config, currentVaultUri);
}

const reportSync = (report: SyncReport): void => emit('sync:statusChanged', report);

function startMobileSync(config: SyncSettings): void {
  stopMobileSync();
  if (config.syncMode !== 'server' || !vaultFS || !index || !currentVaultKey) return;
  if (!config.serverUrl || !config.syncToken) {
    reportSync({
      status: 'error',
      detail: 'The server address or the token is missing. Notes are not synced.',
    });
    return;
  }
  const unsupported = unsupportedServerUrl(config.serverUrl);
  if (unsupported) {
    reportSync({ status: 'error', detail: unsupported });
    return;
  }

  const liveFS = vaultFS;
  const liveIndex = index;
  const ctx = getCtx();
  const client = new SyncClient(config.serverUrl, config.syncToken);

  const fs: SyncFS = {
    readFile: (p) => liveFS.readFile(p),
    // Both take turns with the editor's saves and fail if one of them came in between.
    writeFile: (p, c, expected) => writeSyncedNote(ctx, p, c, expected),
    deleteFile: (p, expected) => deleteSyncedFile(ctx, p, expected),
    listDirectory: (p) => liveFS.listDirectory(p),
    exists: (p) => liveFS.exists(p),
    readBinaryFile: (p) => liveFS.readBinaryFile(p),
    writeBinaryFile: async (p, b64) => {
      // Skip the self-write hash for binaries: the poll watcher reads files as
      // UTF-8 and sha1s them, which can never match a base64 attribution. A
      // spurious echo on a binary is harmless (next pass no-ops on equal etag).
      await liveFS.writeBinaryFile(p, b64);
    },
  };

  syncEngine = new SyncEngine({
    client,
    fs,
    cache:
      Capacitor.isNativePlatform() && currentVaultUri
        ? new NativeEtagCache({ vaultUri: currentVaultUri, serverUrl: config.serverUrl })
        : new LocalStorageEtagCache(currentVaultKey, config.serverUrl),
    hash: sha256Hex16,
    isOnline: () => navigator.onLine,
    // Includes held-back deletions; the UI asks and answers with sync:resolveHeldDeletes.
    onStatus: (status, info) => reportSync({ status, ...info }),
    onConflict: async (path, serverContent) => {
      const { conflict, record: rec } = await acceptServerVersion(ctx, path, serverContent);
      emit('vault:conflictDetected', conflict);
      emit('vault:fileChanged', { event: 'change', relativePath: path, record: rec, selfWrite: false });
    },
    // selfWrite: false, because for an open editor a pulled version is a foreign
    // edit. The poll watcher still recognises its echo through selfWriteHashes.
    onLocalWrite: async (path) => {
      if (!path.endsWith('.md')) return; // attachments are not indexed
      const rec = await liveIndex.addOrRefresh(liveFS, path);
      emit('vault:fileChanged', { event: 'change', relativePath: path, record: rec, selfWrite: false });
    },
    onLocalDelete: async (path) => {
      if (!(await forgetDeletedNote(ctx, path))) return;
      emit('vault:fileDeleted', path);
    },
  });

  resumeMobileSync();
}

/** (Re-)starts the poll watcher for the open vault (native only). */
function startWatcher(): void {
  if (!vaultFS || !index) return;
  // Inject a scanConflicts thunk so the watcher can diff conflicts each tick
  // without importing vault ops (M6.5.2).
  watcher = watchVaultByPoll(
    vaultFS,
    index,
    (channel, payload) => {
      // Changed by another app: that has to reach the server just as soon.
      if (channel === 'vault:fileChanged') {
        noteLocalChange((payload as FileChangedEvent).relativePath);
      }
      emit(channel, payload);
    },
    selfWriteHashes,
    () => scanExistingConflicts(getCtx()),
  );
}

function stopWatcher(): void {
  watcher?.close();
  watcher = null;
}

/**
 * Makes `uri` the root of the native plugin. There is only one root, so if the folder
 * cannot be read the previous vault becomes active again before this throws.
 */
async function switchNativeRoot(uri: string, capFS: CapacitorVaultFS): Promise<void> {
  const previous = currentVaultUri;
  try {
    await NativeVaultPlugin.setRoot({ uri });
    // An unreadable folder (e.g. permission revoked) must not look like an empty vault.
    await capFS.listDirectory('');
  } catch (err) {
    if (previous && previous !== uri) await NativeVaultPlugin.setRoot({ uri: previous });
    if (previous && vaultFS && index) {
      startWatcher();
      startMobileSync(readSyncConfig());
    }
    throw err;
  }
  currentVaultUri = uri;
}

/** Lets the user choose a file. Returns its name and the link destination for a note. */
async function pickFileLink(notePath: string): Promise<{ name: string; href: string } | null> {
  if (!Capacitor.isNativePlatform() || !currentVaultUri) {
    throw new Error('Files cannot be linked in the browser preview.');
  }
  const { uri, name } = await NativeVaultPlugin.pickFile();
  if (!uri) return null;
  const path = pathInFolder(currentVaultUri, uri);
  // Only a link inside the vault works on other devices, too.
  if (path) return { name, href: encodeLinkPath(relativeTo(notePath, path)) };
  return { name, href: uri.replaceAll('(', '%28').replaceAll(')', '%29') };
}

/** The file that the user was asked about, see openedFile.ts. */
let openedFile: OpenedFile | null = null;

/** Opens a vault file in another app (native) or a new tab (browser dev build). */
async function openVaultFile(path: string): Promise<void> {
  if (Capacitor.isNativePlatform()) {
    await NativeVaultPlugin.openFile({ path });
    return;
  }
  const bytes = base64ToBytes(await getCtx().vaultFS.readBinaryFile(path));
  const url = URL.createObjectURL(new Blob([bytes as BlobPart]));
  window.open(url, '_blank', 'noopener');
}

// ---------------------------------------------------------------------------
// Dispatch table
// ---------------------------------------------------------------------------

async function dispatch(channel: string, args: unknown[]): Promise<unknown> {
  switch (channel) {
    // -----------------------------------------------------------------------
    case 'vault:open': {
      const isNative = Capacitor.isNativePlatform();
      // The native plugin has a single active root. A pass still running for the
      // previous vault would continue on the new one, so it must end before switching.
      stopMobileSync();
      await syncInFlight?.done;
      // The watcher would compare the old index with the files of the new root.
      stopWatcher();

      if (isNative) {
        // A background pass from an earlier session may still be running.
        await stopNativeSync();
        // Native path: open the SAF vault
        const capFS = new CapacitorVaultFS();
        const uriArg = args[0] as string | undefined;
        if (uriArg) await adoptSharedSyncConfig(uriArg);

        if (uriArg && uriArg !== 'default') {
          // Opening a specific URI (from getRecent click or auto-open)
          await switchNativeRoot(uriArg, capFS);
        } else {
          // Load previously saved URI (returning user)
          await capFS.open();
          try {
            const { uri } = await NativeVaultPlugin.getSavedFolder();
            currentVaultUri = uri;
          } catch {
            currentVaultUri = null;
          }
        }
        currentVaultKey = currentVaultUri;
        vaultFS = capFS;
      } else {
        // Browser/web path: IndexedDB + demo seed
        const dbName = (args[0] as string | undefined) ?? 'notes-vault';
        const webFS = new WebVaultFS(dbName);
        await webFS.open();
        if (await webFS.isEmpty()) {
          await webFS.seed(DEMO_NOTES);
        }
        currentVaultKey = `web:${dbName}`;
        await adoptSharedSyncConfig(currentVaultKey);
        vaultFS = webFS;
      }

      index = await buildVaultIndex(vaultFS);

      selfWriteHashes.clear();

      if (Capacitor.isNativePlatform()) {
        // M6.5.1 — emit any conflict files that already exist in the vault.
        for (const { record } of await scanExistingConflicts(getCtx())) {
          emit('vault:conflictDetected', record);
        }

        startWatcher();
        if (currentVaultUri) rememberVault(currentVaultUri);
      }

      // Start server-mode sync if configured (no-op for syncthing/none).
      const openConfig = readSyncConfig();
      startMobileSync(openConfig);
      // Forward to native so background sync can run while the WebView is dead.
      forwardSyncConfig(openConfig);

      return index.getAllNotes();
    }

    // -----------------------------------------------------------------------
    case 'vault:inspect': {
      if (!Capacitor.isNativePlatform()) return null;
      const uri = args[0] as string;
      // Opened before, so the user has already agreed.
      if (readRecentVaults().some((v) => v.path === uri)) return null;
      if ((await NativeVaultPlugin.getSavedFolder()).uri === uri) return null;
      return NativeVaultPlugin.inspectFolder({ uri });
    }

    case 'vault:getRecent': {
      if (Capacitor.isNativePlatform()) {
        const recent = readRecentVaults();
        if (recent.length > 0) return recent;
        // Older versions kept only the current folder, on the native side.
        try {
          const { uri } = await NativeVaultPlugin.getSavedFolder();
          if (uri) {
            return [{ path: uri, name: 'My Notes', lastOpened: new Date().toISOString() }];
          }
        } catch {
          // Permission may have been revoked; fall through to empty list
        }
        return [];
      }
      return [{ path: 'default', name: 'My Notes', lastOpened: new Date().toISOString() }];
    }

    case 'vault:getBacklinks': {
      const noteId = args[0] as string;
      return index?.getBacklinks(noteId) ?? [];
    }

    case 'vault:getRelationshipTypes': {
      return index?.getRelationshipTypes() ?? [];
    }

    // -----------------------------------------------------------------------
    case 'file:read': {
      if (!vaultFS) throw new Error('Vault not open');
      const path = args[0] as string;
      return vaultFS.readFile(path);
    }

    case 'file:write': {
      const [relPath, content, base] = args as [string, string, string | undefined];
      const conflict = await writeNote(getCtx(), relPath, content, base);
      noteLocalChange(relPath);
      const record = index!.getNoteByPath(relPath);
      if (record) await synthesizeChanged(relPath, 'change', record);
      return conflict;
    }

    case 'file:create': {
      const [title, dir] = args as [string, string | undefined];
      const record = await createNote(getCtx(), title, dir);
      noteLocalChange(record.path);
      await synthesizeChanged(record.path, 'add', record);
      return record;
    }

    case 'file:move': {
      const [relPath, targetDir] = args as [string, string];
      const result = await moveNote(getCtx(), relPath, targetDir).finally(() => noteLocalChange());
      await synthesizeChanged(result.renamed.path, 'add', result.renamed);
      return result;
    }

    case 'folder:create': {
      const [parent, name] = args as [string, string];
      return createFolder(getCtx(), parent, name);
    }

    case 'folder:list': {
      return listEmptyFolders(getCtx().vaultFS);
    }

    case 'file:rename': {
      const [relPath, newTitle] = args as [string, string];
      // Also after a failure: some of the links may have been rewritten already.
      const result = await renameNote(getCtx(), relPath, newTitle).finally(() => noteLocalChange());
      await synthesizeChanged(result.renamed.path, 'add', result.renamed);
      return result;
    }

    case 'file:delete': {
      const relPath = args[0] as string;
      await deleteNote(getCtx(), relPath);
      noteLocalChange(relPath);
      emit('vault:fileDeleted', relPath);
      return undefined;
    }

    case 'file:updateFrontmatter': {
      const [relPath, patch] = args as [string, Partial<{ tags: string[]; emoji: string | null }>];
      const record = await updateFrontmatter(getCtx(), relPath, patch);
      noteLocalChange(relPath);
      await synthesizeChanged(relPath, 'change', record);
      return record;
    }

    case 'image:save': {
      const [base64, ext, activePath] = args as [string, string, string];
      const src = await saveImage(getCtx(), base64, ext, activePath);
      noteLocalChange(activePath);
      return src;
    }

    case 'image:read': {
      const [notePath, src] = args as [string, string];
      return readImage(getCtx(), notePath, src);
    }

    case 'link:open': {
      const [notePath, href] = args as [string, string];
      if (isAndroidFileLink(href) && Capacitor.isNativePlatform()) {
        await NativeVaultPlugin.openDocument({ uri: href.trim() });
        return undefined;
      }
      const target = resolveLinkTarget(notePath, href);
      if (target.kind === 'outside') {
        throw new Error('the file is outside the vault folder, where this app has no access.');
      }
      // Capacitor hands URLs outside of the app origin to the system.
      if (target.kind === 'external') window.open(target.url, '_blank', 'noopener');
      else if (target.kind === 'vault') await openVaultFile(target.path);
      return undefined;
    }

    case 'link:pickFile': {
      return pickFileLink(args[0] as string);
    }

    // -----------------------------------------------------------------------
    case 'app:openFileTake': {
      const { file } = await NativeVaultPlugin.takeOpenedFile();
      if (!file) return null;
      openedFile = file;
      const current = currentVaultUri && vaultFS && index ? { uri: currentVaultUri, fs: vaultFS } : null;
      return resolveOpenedFile(file, current, readRecentVaults().map((v) => v.path));
    }

    case 'app:openFileNote': {
      const [vaultPath, relPath] = args as [string, string];
      if (vaultPath !== currentVaultUri || !index) throw new Error('The vault is not open');
      // It may be newer than what the watcher has reported.
      return index.getNoteByPath(relPath) ?? index.addOrRefresh(getCtx().vaultFS, relPath);
    }

    case 'app:openFileCopy': {
      const text = openedFile && textOf(openedFile);
      if (!openedFile || text === null) throw new Error('There is no file to copy.');
      const record = await createNote(getCtx(), titleOf(openedFile), undefined, text);
      openedFile = null;
      noteLocalChange(record.path);
      await synthesizeChanged(record.path, 'add', record);
      return record;
    }

    // -----------------------------------------------------------------------
    case 'sync:resolveConflict': {
      const [notePath, conflictFilePath, mergedContent, base] = args as [string, string, string, string | undefined];
      const resolution = await resolveConflict(getCtx(), notePath, conflictFilePath, mergedContent, base);
      noteLocalChange(notePath);
      await synthesizeChanged(notePath, 'change', resolution.record);
      return resolution;
    }

    case 'sync:createConflictFromExternal': {
      const [notePath, timestamp] = args as [string, string];
      return createConflictFromExternal(getCtx(), notePath, timestamp);
    }

    // -----------------------------------------------------------------------
    case 'dialog:openFolder': {
      if (Capacitor.isNativePlatform()) {
        // Launch SAF folder picker; returns the chosen URI string
        const capFS = new CapacitorVaultFS();
        const uri = await capFS.pickFolder();
        return uri; // null if cancelled
      }
      // Browser dev build: return the fixed vault name
      return 'default';
    }

    case 'app:flushDone': {
      // The OS does not let us delay pausing; only the sync hand-off waits for this.
      finishFlush?.();
      return undefined;
    }

    case 'export:zip': {
      if (!Capacitor.isNativePlatform()) {
        throw new Error('Export is not available in the browser preview.');
      }
      // Native writes the archive straight to the chosen document. Passing it through
      // the WebView would need the whole vault in memory, several times over.
      const { name } = await NativeVaultPlugin.exportZip({ name: 'vault.zip' });
      return name;
    }

    // -----------------------------------------------------------------------
    case 'sync:getConfig': {
      return readSyncConfig();
    }

    case 'sync:setConfig': {
      const config = args[0] as SyncSettings;
      if (!currentVaultKey) throw new Error('Vault not open');
      writeSyncConfig(config);
      startMobileSync(config);
      // Forward to native, which schedules or cancels the periodic background sync.
      forwardSyncConfig(config);
      return undefined;
    }

    case 'sync:testConnection': {
      const [url, token] = args as [string, string];
      const unsupported = unsupportedServerUrl(url);
      if (unsupported) return { ok: false, error: unsupported };
      try {
        const res = await new SyncClient(url, token).test();
        return { ok: res.ok, version: res.version };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    }

    case 'sync:forceSync': {
      if (syncEngine) await runMobileSync();
      // Syncthing: look for files that it has delivered since the last poll.
      else await watcher?.poll();
      return undefined;
    }

    case 'sync:resolveHeldDeletes': {
      const [action, held] = args as ['delete' | 'restore', HeldDeletes];
      const engine = syncEngine;
      if (engine) await trackPass(engine, () => engine.resolveHeldDeletes(action, held));
      return undefined;
    }

    // -----------------------------------------------------------------------
    // Anytype import (M8). Mobile has no native file dialog, so the UI reads the
    // chosen .zip via a hidden <input type="file"> and hands us its bytes. The
    // import pipeline itself is platform-neutral.
    case 'import:anytypePick': {
      // No native picker yet — the UI falls back to its bytes-based flow.
      return null;
    }

    case 'import:anytypePreviewBytes': {
      const source = await ZipImportSource.fromBuffer(args[0] as Uint8Array);
      const { summary } = await prepareImport(source, { vaultFS: getCtx().vaultFS });
      return summary satisfies ImportSummary;
    }

    case 'import:anytypeRunBytes': {
      const source = await ZipImportSource.fromBuffer(args[0] as Uint8Array);
      const ctx = getCtx();
      const { notes, attachments, summary } = await prepareImport(source, { vaultFS: ctx.vaultFS });
      const { skipped } = await writeImport(ctx, notes, attachments, (done, total) => {
        emit('import:progress', { done, total });
      }).finally(() => noteLocalChange());
      // Refresh the sidebar/index with every freshly written note.
      for (const note of notes) {
        const record = index!.getNoteByPath(note.relativePath);
        if (record) await synthesizeChanged(note.relativePath, 'add', record);
      }
      return { ...summary, skipped: [...summary.skipped, ...skipped] } satisfies ImportSummary;
    }

    case 'import:anytypePreview':
    case 'import:anytypeRun': {
      // Path-based channels: no filesystem path is available on mobile.
      throw new Error('Anytype path-based import is not available on mobile; use the bytes-based flow');
    }

    default:
      console.warn(`[bridge] unhandled channel: ${channel}`);
      return undefined;
  }
}

// ---------------------------------------------------------------------------
// Public install
// ---------------------------------------------------------------------------

export function installBridge(): void {
  registerSyncHandoff({ pause: pauseMobileSync, resume: resumeMobileSync });

  const invoke = <T>(channel: string, ...args: unknown[]): Promise<T> =>
    dispatch(channel, args) as Promise<T>;

  const on = (channel: string, handler: (...args: unknown[]) => void): (() => void) => {
    if (!listeners.has(channel)) listeners.set(channel, new Set());
    listeners.get(channel)!.add(handler);
    return () => listeners.get(channel)?.delete(handler);
  };

  // Save pending edits before Android may freeze or kill the WebView.
  if (Capacitor.isNativePlatform()) {
    void App.addListener('pause', () => emit('app:flushRequest', undefined));
    void NativeVaultPlugin.addListener('fileOpened', () => emit('app:openFileRequested', undefined));
  }

  // On native, e2eVaultPath is null — VaultOpenScreen handles the first-open/re-open flow.
  // On web (browser dev build), 'default' triggers the IndexedDB auto-open in App.tsx.
  const e2eVaultPath = Capacitor.isNativePlatform() ? null : 'default';

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (window as any).electronAPI = {
    invoke,
    on,
    platform: Capacitor.isNativePlatform() ? Capacitor.getPlatform() : 'web',
    e2eVaultPath,
    opensFiles: Capacitor.isNativePlatform(),
  };
}

// Backward-compat alias (removed when all callers updated)
export { installBridge as installMockBridge };
