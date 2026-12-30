import { app, dialog } from 'electron';
import type { OpenDialogOptions } from 'electron';
import { IPC } from '@notes-app/common';
import type { SyncSettings } from '@notes-app/common';
import { handle } from '../appPage.js';
import * as vault from '../vaultManager.js';
import * as settings from '../store.js';
import * as syncManager from '../syncManager.js';
import { takeOpenFileRequest } from '../openFile.js';
import { getMainWindow } from '../mainWindow.js';

function showOpenDialog(options: OpenDialogOptions) {
  const win = getMainWindow();
  return win ? dialog.showOpenDialog(win, options) : dialog.showOpenDialog(options);
}

/**
 * Folders and archives that the user has chosen while the app runs. The page cannot open others,
 * apart from the recent vaults.
 */
const chosenPaths = new Set<string>();

function choose(path: string | undefined): string | null {
  if (path) chosenPaths.add(path);
  return path ?? null;
}

function requireChosen(path: string): void {
  if (!chosenPaths.has(path)) throw new Error(`Not chosen by the user: ${path}`);
}

export function registerIpcHandlers() {
  choose(process.env['E2E_VAULT_PATH']);

  // ─── Dialog ──────────────────────────────────────────────────────────────
  handle(IPC.DIALOG_OPEN_FOLDER, async () => {
    const result = await showOpenDialog({
      properties: ['openDirectory'],
      title: 'Open vault folder',
      // Electron would start in Downloads, which is no place for notes.
      defaultPath: app.getPath('documents'),
    });
    return result.canceled ? null : choose(result.filePaths[0]);
  });

  // ─── Vault ───────────────────────────────────────────────────────────────
  handle(IPC.VAULT_OPEN, async (_event, vaultPath: string) => {
    const recent = await settings.getRecentVaults();
    if (!recent.some((v) => v.path === vaultPath)) requireChosen(vaultPath);
    const notes = await vault.openVault(vaultPath);
    await settings.addRecentVault(vaultPath);
    return notes;
  });

  handle(IPC.VAULT_INSPECT, async (_event, vaultPath: string) => {
    const recent = await settings.getRecentVaults();
    // Opened before, so the user has already agreed.
    if (recent.some((v) => v.path === vaultPath)) return null;
    requireChosen(vaultPath);
    return vault.inspectVault(vaultPath);
  });

  handle(IPC.VAULT_GET_RECENT, async () => {
    return settings.getRecentVaults();
  });

  // ─── Files opened through the OS ────────────────────────────────────────
  handle(IPC.OPEN_FILE_TAKE, async () => {
    const recent = await settings.getRecentVaults();
    const request = await takeOpenFileRequest(
      vault.getVaultRoot(),
      recent.map((v) => v.path),
    );
    // The page asks before it opens a folder that is not known yet.
    if (request?.kind === 'note') choose(request.vaultPath);
    return request;
  });

  handle(IPC.OPEN_FILE_NOTE, async (_event, vaultPath: string, relativePath: string) => {
    return vault.noteAt(vaultPath, relativePath);
  });

  // ─── File operations ─────────────────────────────────────────────────────
  handle(IPC.FILE_READ, async (_event, relativePath: string) => {
    return vault.readFile(relativePath);
  });

  handle(
    IPC.FILE_WRITE,
    async (_event, relativePath: string, content: string, base?: string) => {
      return vault.writeFile(relativePath, content, base);
    }
  );

  handle(IPC.FILE_CREATE, async (_event, title: string, dir?: string) => {
    return vault.createFile(title, dir);
  });

  handle(IPC.FILE_MOVE, async (_event, relativePath: string, targetDir: string) => {
    return vault.moveFile(relativePath, targetDir);
  });

  handle(IPC.FILE_RENAME, async (_event, relativePath: string, newTitle: string) => {
    return vault.renameFile(relativePath, newTitle);
  });

  handle(IPC.FILE_DELETE, async (_event, relativePath: string) => {
    await vault.deleteFile(relativePath);
  });

  // ─── Folders ─────────────────────────────────────────────────────────────
  handle(IPC.FOLDER_CREATE, async (_event, parent: string, name: string) => {
    return vault.createFolder(parent, name);
  });

  handle(IPC.FOLDER_LIST, async () => {
    return vault.listFolders();
  });

  // ─── Frontmatter patch ───────────────────────────────────────────────────
  handle(
    IPC.FILE_UPDATE_FRONTMATTER,
    async (
      _event,
      relativePath: string,
      patch: Partial<{ tags: string[]; emoji: string | null }>
    ) => {
      return vault.updateFrontmatter(relativePath, patch);
    }
  );

  // ─── Backlinks ───────────────────────────────────────────────────────────
  handle(IPC.VAULT_GET_BACKLINKS, async (_event, noteId: string) => {
    return vault.getIndex()?.getBacklinks(noteId) ?? [];
  });

  handle(IPC.VAULT_GET_RELATIONSHIP_TYPES, async () => {
    return vault.getIndex()?.getRelationshipTypes() ?? [];
  });

  // ─── Image ───────────────────────────────────────────────────────────────
  handle(IPC.IMAGE_SAVE, async (_event, base64: string, ext: string, activePath: string) => {
    return vault.saveImage(base64, ext, activePath || 'untitled.md');
  });

  handle(IPC.IMAGE_READ, async (_event, notePath: string, src: string) => {
    return vault.readImage(notePath, src);
  });

  // ─── Links ───────────────────────────────────────────────────────────────
  handle(IPC.LINK_OPEN, async (_event, notePath: string, href: string) => {
    await vault.openLink(notePath, href);
  });

  handle(IPC.LINK_PICK_FILE, async (_event, notePath: string) => {
    return vault.pickFileLink(notePath);
  });

  handle(IPC.LINK_FOR_FILE, async (_event, notePath: string, absolutePath: string) => {
    return vault.linkForFile(notePath, absolutePath);
  });

  // ─── Sync / conflict resolution ──────────────────────────────────────────
  handle(
    IPC.SYNC_RESOLVE_CONFLICT,
    async (
      _event,
      notePath: string,
      conflictFilePath: string,
      mergedContent: string,
      base?: string
    ) => {
      return vault.resolveConflict(notePath, conflictFilePath, mergedContent, base);
    }
  );

  handle(
    IPC.SYNC_CREATE_CONFLICT_FROM_EXTERNAL,
    async (_event, notePath: string, timestamp: string) => {
      return vault.createConflictFromExternal(notePath, timestamp);
    }
  );

  // ─── Sync — server mode (M7) ──────────────────────────────────────────────
  handle(IPC.SYNC_GET_CONFIG, async () => {
    const root = vault.getVaultRoot();
    return root ? settings.getSyncConfig(root) : null;
  });

  handle(IPC.SYNC_SET_CONFIG, async (_event, config: SyncSettings) => {
    const root = vault.getVaultRoot();
    if (!root) throw new Error('No vault open');
    await settings.setSyncConfig(root, config);
    vault.applySyncConfig(config);
  });

  handle(IPC.SYNC_TEST_CONNECTION, async (_event, url: string, token: string) => {
    return syncManager.testConnection(url, token);
  });

  handle(IPC.SYNC_FORCE_SYNC, async (_event, remind?: boolean) => {
    await syncManager.forceSync(remind);
  });

  // ─── Export ──────────────────────────────────────────────────────────────
  handle(IPC.EXPORT_ZIP, async () => {
    return vault.exportZip();
  });

  // ─── Import — Anytype (M8) ────────────────────────────────────────────────
  handle(IPC.IMPORT_ANYTYPE_PICK, async () => {
    // E2E injection: skip the native dialog when a fixture path is provided.
    const injected = process.env['E2E_IMPORT_ZIP'];
    if (injected) return choose(injected);
    const result = await showOpenDialog({
      title: 'Import from Anytype',
      properties: ['openFile'],
      filters: [{ name: 'Anytype export', extensions: ['zip'] }],
    });
    return result.canceled ? null : choose(result.filePaths[0]);
  });

  handle(IPC.IMPORT_ANYTYPE_PREVIEW, async (_event, filePath: string) => {
    requireChosen(filePath);
    return vault.importAnytypePreview(filePath);
  });

  handle(IPC.IMPORT_ANYTYPE_RUN, async (_event, filePath: string) => {
    requireChosen(filePath);
    return vault.importAnytypeRun(filePath);
  });
}
