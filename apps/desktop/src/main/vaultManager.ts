import { relative, basename, dirname, extname, isAbsolute, join, sep } from 'path';
import { pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { readdir, readFile as readFileNode, realpath } from 'node:fs/promises';
import { dialog, shell } from 'electron';
import type { MessageBoxOptions, OpenDialogOptions } from 'electron';
import { IPC, encodeLinkPath, isAndroidFileLink, resolveLinkTarget } from '@notes-app/common';
import type { ConflictResolution, FolderOverview, NoteRecord, ConflictRecord } from '@notes-app/common';
import {
  buildVaultIndex,
  watchVault,
  NodeVaultFS,
  scanExistingConflicts,
  writeNote,
  createNote,
  createFolder as createFolderOp,
  moveNote,
  inspectFolder,
  listEmptyFolders,
  renameNote,
  updateFrontmatter as updateFrontmatterOp,
  deleteNote,
  saveImage as saveImageOp,
  readImage as readImageOp,
  resolveConflict as resolveConflictOp,
  createConflictFromExternal as createConflictFromExternalOp,
  propagateRename,
} from '@notes-app/vault';
import type { RenameResult, VaultImage, VaultIndex, VaultWatcher, VaultOpsContext } from '@notes-app/vault';
import { isConflictFile, primaryPathForConflict } from '@notes-app/sync';
import { ZipArchive } from 'archiver';
import { noteLocalChange, startSync, stopSync } from './syncManager.js';
import { getSyncConfig } from './store.js';
import { getMainWindow, sendToRenderer } from './mainWindow.js';
import { isScannedNote } from './openFile.js';
import type { SyncSettings } from '@notes-app/common';
import { ZipImportSource, prepareImport, writeImport } from '@notes-app/import';
import type { ImportSummary } from '@notes-app/import';

let currentVaultRoot: string | null = null;
let vaultFS: NodeVaultFS | null = null;
let vaultIndex: VaultIndex | null = null;
let watcher: VaultWatcher | null = null;

// Pending unlinks: id → { title, relativePath, timer } — used to correlate rename pairs
const pendingUnlinks = new Map<string, { title: string; relativePath: string; timer: ReturnType<typeof setTimeout> }>();
const RENAME_WINDOW_MS = 2000;

// Self-write attribution: tracks SHA-1 hashes of content the app last wrote per path.
// The watcher compares incoming file content against this to suppress self-write echoes.
const selfWriteHashes = new Map<string, string>();

function sha1(content: string): string {
  return createHash('sha1').update(content).digest('hex');
}

function getCtx(): VaultOpsContext {
  if (!vaultFS || !vaultIndex) throw new Error('No vault open');
  return {
    vaultFS,
    index: vaultIndex,
    generateId: () => crypto.randomUUID(),
    onDidWrite: (relativePath, content) => selfWriteHashes.set(relativePath, sha1(content)),
  };
}

export function getVaultRoot() {
  return currentVaultRoot;
}

export function getIndex() {
  return vaultIndex;
}

/** Counts the notes of a folder that is not open yet. Reads no file. */
export async function inspectVault(vaultPath: string): Promise<FolderOverview> {
  return inspectFolder(new NodeVaultFS(vaultPath));
}

/** Forgets what is known about files of the open vault. */
function resetFileTracking(): void {
  for (const { timer } of pendingUnlinks.values()) clearTimeout(timer);
  pendingUnlinks.clear();
  selfWriteHashes.clear();
}

export async function openVault(vaultPath: string) {
  // Fail before the open vault is touched. A missing folder would look like an empty vault.
  await readdir(vaultPath);
  // The old engine must not outlive its vault, not even while the new one is indexed.
  stopSync();
  await watcher?.close();
  // Paths of the previous vault mean other files in this one.
  resetFileTracking();

  currentVaultRoot = vaultPath;
  const openedFS = new NodeVaultFS(vaultPath);
  vaultFS = openedFS;
  vaultIndex = await buildVaultIndex(vaultFS);

  watcher = watchVault(vaultPath, async (event, absolutePath) => {
    if (!vaultIndex || vaultFS !== openedFS) return;
    const relativePath = relative(vaultPath, absolutePath);
    const name = basename(absolutePath);

    if (event === 'unlink') {
      if (isConflictFile(name)) {
        sendToRenderer(IPC.VAULT_CONFLICT_REMOVED, relativePath);
        return;
      }

      const existingRecord = vaultIndex.getNoteByPath(relativePath);
      if (existingRecord) {
        const id = existingRecord.id;
        const timer = setTimeout(() => {
          pendingUnlinks.delete(id);
          vaultIndex?.removeByPath(relativePath);
          noteLocalChange(relativePath);
          sendToRenderer(IPC.VAULT_FILE_CHANGED, { event: 'unlink', relativePath });
        }, RENAME_WINDOW_MS);
        pendingUnlinks.set(id, { title: existingRecord.title, relativePath, timer });
      } else {
        vaultIndex.removeByPath(relativePath);
        sendToRenderer(IPC.VAULT_FILE_CHANGED, { event: 'unlink', relativePath });
      }
      return;
    }

    if (isConflictFile(name)) {
      const primaryRelPath = primaryPathForConflict(relativePath) ?? relativePath;
      const note = vaultIndex.getNoteByPath(primaryRelPath);
      sendToRenderer(IPC.VAULT_CONFLICT_DETECTED, {
        noteId: note?.id ?? '',
        notePath: primaryRelPath,
        conflictFilePath: relativePath,
        detectedAt: new Date(),
      } satisfies ConflictRecord);
      return;
    }

    try {
      const record = await vaultIndex.addOrRefresh(vaultFS, relativePath);
      if (vaultFS !== openedFS) return; // another vault was opened meanwhile
      const pending = pendingUnlinks.get(record.id);
      if (pending) {
        clearTimeout(pending.timer);
        pendingUnlinks.delete(record.id);
      }
      // Same path again: the file was replaced (e.g. by a sync tool), not renamed.
      if (pending && pending.relativePath !== relativePath) {
        vaultIndex.removeByPath(pending.relativePath);
        noteLocalChange();
        const propagated = await propagateRename(getCtx(), pending.title, record.title);
        // 'add' first: it moves the record to its new path, so 'unlink' does not close an open note.
        sendToRenderer(IPC.VAULT_FILE_CHANGED, { event: 'add', relativePath, record });
        sendToRenderer(IPC.VAULT_FILE_CHANGED, { event: 'unlink', relativePath: pending.relativePath });
        for (const updated of propagated) {
          sendToRenderer(IPC.VAULT_FILE_CHANGED, { event: 'change', relativePath: updated.path, record: updated });
        }
      } else {
        // Determine whether this event echoes the app's own last write.
        // If the on-disk content matches what we last wrote, this is a self-write echo
        // and should not trigger a conflict or a silent-reload in the renderer.
        let selfWrite = false;
        const knownHash = selfWriteHashes.get(relativePath);
        if (knownHash !== undefined && vaultFS) {
          try {
            const onDisk = await vaultFS.readFile(relativePath);
            selfWrite = sha1(onDisk) === knownHash;
          } catch {
            // If the file is transiently unreadable, treat as external.
          }
        }
        // Edited with another program: that has to reach the server just as soon.
        if (!selfWrite) noteLocalChange(relativePath);
        sendToRenderer(IPC.VAULT_FILE_CHANGED, {
          event: pending ? 'change' : event,
          relativePath,
          record,
          selfWrite,
        });
      }
    } catch {
      // File may have been deleted immediately after event
    }
  });

  // Surface any conflict files that already existed when the vault was opened
  const conflicts = await scanExistingConflicts(getCtx());
  for (const { record } of conflicts) {
    sendToRenderer(IPC.VAULT_CONFLICT_DETECTED, record);
  }

  // Start server-mode sync if configured (no-op for syncthing/none).
  const syncConfig = await getSyncConfig(vaultPath);
  startSync({ config: syncConfig, ctx: getCtx(), vaultPath });

  return vaultIndex.getAllNotes();
}

/** Restarts the sync engine with a new config (called after settings change). */
export function applySyncConfig(config: SyncSettings): void {
  if (!currentVaultRoot || !vaultFS || !vaultIndex) {
    stopSync();
    return;
  }
  startSync({ config, ctx: getCtx(), vaultPath: currentVaultRoot });
}

/** Runs an operation that changes the vault and has the result synced soon, also a partial one. */
async function changing<T>(operation: Promise<T>): Promise<T> {
  try {
    return await operation;
  } finally {
    noteLocalChange();
  }
}

export async function readFile(relativePath: string): Promise<string> {
  if (!vaultFS) throw new Error('No vault open');
  return vaultFS.readFile(relativePath);
}

export async function writeFile(
  relativePath: string,
  body: string,
  baseBody?: string,
): Promise<ConflictRecord | null> {
  return changing(writeNote(getCtx(), relativePath, body, baseBody));
}

export async function createFile(title: string, dir?: string): Promise<NoteRecord> {
  return changing(createNote(getCtx(), title, dir));
}

export async function moveFile(relativePath: string, targetDir: string): Promise<RenameResult> {
  return changing(moveNote(getCtx(), relativePath, targetDir));
}

export async function createFolder(parent: string, name: string): Promise<string> {
  return createFolderOp(getCtx(), parent, name);
}

/** Folders that do not follow from the paths of the notes. */
export async function listFolders(): Promise<string[]> {
  return listEmptyFolders(getCtx().vaultFS);
}

export async function renameFile(
  relativePath: string,
  newTitle: string,
): Promise<RenameResult> {
  return changing(renameNote(getCtx(), relativePath, newTitle));
}

export async function updateFrontmatter(
  relativePath: string,
  patch: Partial<{ tags: string[]; emoji: string | null }>,
): Promise<NoteRecord> {
  return changing(updateFrontmatterOp(getCtx(), relativePath, patch));
}

export async function deleteFile(relativePath: string): Promise<void> {
  return changing(deleteNote(getCtx(), relativePath));
}

export async function saveImage(
  base64: string,
  ext: string,
  activeRelativePath: string,
): Promise<string> {
  return changing(saveImageOp(getCtx(), base64, ext, activeRelativePath));
}

export async function readImage(notePath: string, src: string): Promise<VaultImage | null> {
  return readImageOp(getCtx(), notePath, src);
}

/**
 * File types that open without a question: no program runs what is in them. A link in a synced
 * note may point to any file that was synced along with it. HTML and SVG are missing because
 * they can contain scripts.
 */
const HARMLESS_EXTENSIONS = new Set([
  '.md', '.txt', '.csv', '.tsv', '.log', '.json', '.yaml', '.yml', '.bib',
  '.pdf', '.epub', '.docx', '.xlsx', '.pptx', '.odt', '.ods', '.odp', '.rtf', '.pages', '.numbers', '.key',
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.avif', '.bmp', '.tif', '.tiff', '.heic', '.ico',
  '.mp3', '.m4a', '.aac', '.wav', '.flac', '.ogg', '.opus', '.mp4', '.m4v', '.mov', '.mkv', '.webm', '.avi',
]);

/** Opens the destination of a link in a note with the default app of the OS. */
export async function openLink(notePath: string, href: string): Promise<void> {
  if (!currentVaultRoot) throw new Error('No vault open');
  const target = resolveLinkTarget(notePath, href);
  if (isAndroidFileLink(href)) throw new Error('this file is on the phone where it was linked.');
  if (target.kind === 'blocked') return;
  if (target.kind === 'external') {
    await shell.openExternal(target.url);
    return;
  }

  const file = isAbsolute(target.path) ? target.path : join(currentVaultRoot, target.path);
  if (target.kind === 'outside' || !HARMLESS_EXTENSIONS.has(extname(file).toLowerCase())) {
    const options: MessageBoxOptions = {
      type: 'question',
      message: 'Open this file?',
      detail: file,
      buttons: ['Open', 'Cancel'],
      defaultId: 1,
      cancelId: 1,
    };
    const win = getMainWindow();
    const { response } = await (win
      ? dialog.showMessageBox(win, options)
      : dialog.showMessageBox(options));
    if (response !== 0) return;
  }
  const error = await shell.openPath(file);
  if (error) dialog.showErrorBox('Could not open file', `${file}\n\n${error}`);
}

/** Link destination for a file on disk, relative to the note where possible. */
export function linkForFile(notePath: string, absolutePath: string): string {
  if (!currentVaultRoot) throw new Error('No vault open');
  const path = relative(dirname(join(currentVaultRoot, notePath)), absolutePath);
  // Another drive on Windows: there is no relative path.
  if (isAbsolute(path)) return pathToFileURL(absolutePath).href;
  return encodeLinkPath(sep === '\\' ? path.replaceAll(sep, '/') : path);
}

/** Lets the user choose a file; returns its name and link destination, or null if cancelled. */
export async function pickFileLink(notePath: string): Promise<{ name: string; href: string } | null> {
  if (!currentVaultRoot) throw new Error('No vault open');
  const options: OpenDialogOptions = {
    title: 'Link file',
    buttonLabel: 'Link',
    defaultPath: currentVaultRoot,
    properties: ['openFile'],
  };
  const win = getMainWindow();
  const { filePaths } = await (win
    ? dialog.showOpenDialog(win, options)
    : dialog.showOpenDialog(options));
  const file = filePaths[0];
  return file ? { name: basename(file), href: linkForFile(notePath, file) } : null;
}

/** The record of a note that may be newer than the watcher has reported. */
export async function noteAt(vaultPath: string, relativePath: string): Promise<NoteRecord> {
  if (!vaultFS || !vaultIndex || currentVaultRoot !== vaultPath) {
    throw new Error('The vault is not open');
  }
  const known = vaultIndex.getNoteByPath(relativePath);
  if (known) return known;
  if (!(await isScannedNote(vaultFS, relativePath))) {
    throw new Error(`Not a note of this vault: ${relativePath}`);
  }
  return vaultIndex.addOrRefresh(vaultFS, relativePath);
}

export async function closeVault(): Promise<void> {
  stopSync();
  resetFileTracking();
  // Reset first: a vault opened while the old watcher shuts down must not be cleared.
  const closing = watcher;
  watcher = null;
  vaultIndex = null;
  vaultFS = null;
  currentVaultRoot = null;
  await closing?.close();
}

export async function resolveConflict(
  notePath: string,
  conflictFilePath: string,
  mergedContent: string,
  base?: string,
): Promise<ConflictResolution> {
  return changing(resolveConflictOp(getCtx(), notePath, conflictFilePath, mergedContent, base));
}

export async function createConflictFromExternal(
  notePath: string,
  timestamp: string,
): Promise<ConflictRecord> {
  return createConflictFromExternalOp(getCtx(), notePath, timestamp);
}

/**
 * Reads an Anytype export .zip and returns a preview summary (no writes).
 */
export async function importAnytypePreview(filePath: string): Promise<ImportSummary> {
  const buf = await readFileNode(filePath);
  const source = await ZipImportSource.fromBuffer(new Uint8Array(buf));
  const { summary } = await prepareImport(source, { vaultFS: getCtx().vaultFS });
  return summary;
}

/**
 * Reads an Anytype export .zip and writes the mapped notes into the open vault,
 * streaming progress events to the renderer.
 */
export async function importAnytypeRun(filePath: string): Promise<ImportSummary> {
  const buf = await readFileNode(filePath);
  const source = await ZipImportSource.fromBuffer(new Uint8Array(buf));
  const ctx = getCtx();
  const { notes, attachments, summary } = await prepareImport(source, { vaultFS: ctx.vaultFS });
  const { skipped } = await changing(
    writeImport(ctx, notes, attachments, (done, total) => {
      sendToRenderer(IPC.IMPORT_PROGRESS, { done, total });
    }),
  );
  return { ...summary, skipped: [...summary.skipped, ...skipped] };
}

/**
 * Opens a save dialog and exports the entire vault as a ZIP file.
 * Returns the saved path or null if the user cancelled.
 */
export async function exportZip(): Promise<string | null> {
  if (!currentVaultRoot) throw new Error('No vault open');

  const options = {
    title: 'Export vault to ZIP',
    defaultPath: 'vault.zip',
    filters: [{ name: 'ZIP Archive', extensions: ['zip'] }],
  };
  const win = getMainWindow();
  const result = await (win ? dialog.showSaveDialog(win, options) : dialog.showSaveDialog(options));
  if (result.canceled || !result.filePath) return null;

  const outputPath = result.filePath;
  // Saved inside the vault, the archive must not pack itself (or the export it replaces).
  const inVault = relative(
    await realpath(currentVaultRoot),
    join(await realpath(dirname(outputPath)), basename(outputPath)),
  );
  const ownPath = inVault.startsWith('..') || isAbsolute(inVault)
    ? []
    : [inVault.split(sep).join('/').replace(/[*?[\]{}()!+@|]/g, '\\$&')];
  await new Promise<void>((resolve, reject) => {
    const output = createWriteStream(outputPath);
    const archive = new ZipArchive({ zlib: { level: 9 } });

    output.on('close', resolve);
    archive.on('error', reject);
    archive.pipe(output);

    archive.glob('**/*', {
      cwd: currentVaultRoot!,
      ignore: ['.*', '**/*.tmp', ...ownPath],
      dot: false,
    });

    void archive.finalize();
  });

  return outputPath;
}
