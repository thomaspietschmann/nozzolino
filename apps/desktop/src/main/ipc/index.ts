import { app, ipcMain, dialog } from 'electron';
import type { OpenDialogOptions } from 'electron';
import { IPC } from '@notes-app/common';
import type { SyncSettings } from '@notes-app/common';
import * as vault from '../vaultManager.js';
import * as settings from '../store.js';
import * as syncManager from '../syncManager.js';
import { takeOpenFileRequest } from '../openFile.js';
import { getMainWindow } from '../mainWindow.js';

function showOpenDialog(options: OpenDialogOptions) {
  const win = getMainWindow();
  return win ? dialog.showOpenDialog(win, options) : dialog.showOpenDialog(options);
}

export function registerIpcHandlers() {
  // ─── Dialog ──────────────────────────────────────────────────────────────
  ipcMain.handle(IPC.DIALOG_OPEN_FOLDER, async () => {
    const result = await showOpenDialog({
      properties: ['openDirectory'],
      title: 'Open vault folder',
      // Electron would start in Downloads, which is no place for notes.
      defaultPath: app.getPath('documents'),
    });
    return result.canceled ? null : (result.filePaths[0] ?? null);
  });

  // ─── Vault ───────────────────────────────────────────────────────────────
  ipcMain.handle(IPC.VAULT_OPEN, async (_event, vaultPath: string) => {
    const notes = await vault.openVault(vaultPath);
    await settings.addRecentVault(vaultPath);
    return notes;
  });

  ipcMain.handle(IPC.VAULT_INSPECT, async (_event, vaultPath: string) => {
    const recent = await settings.getRecentVaults();
    // Opened before, so the user has already agreed.
    if (recent.some((v) => v.path === vaultPath)) return null;
    return vault.inspectVault(vaultPath);
  });

  ipcMain.handle(IPC.VAULT_GET_RECENT, async () => {
    return settings.getRecentVaults();
  });

  // ─── Files opened through the OS ────────────────────────────────────────
  ipcMain.handle(IPC.OPEN_FILE_TAKE, async () => {
    const recent = await settings.getRecentVaults();
    return takeOpenFileRequest(
      vault.getVaultRoot(),
      recent.map((v) => v.path),
    );
  });

  ipcMain.handle(IPC.OPEN_FILE_NOTE, async (_event, vaultPath: string, relativePath: string) => {
    return vault.noteAt(vaultPath, relativePath);
  });

  // ─── File operations ─────────────────────────────────────────────────────
  ipcMain.handle(IPC.FILE_READ, async (_event, relativePath: string) => {
    return vault.readFile(relativePath);
  });

  ipcMain.handle(
    IPC.FILE_WRITE,
    async (_event, relativePath: string, content: string, base?: string) => {
      return vault.writeFile(relativePath, content, base);
    }
  );

  ipcMain.handle(IPC.FILE_CREATE, async (_event, title: string, dir?: string) => {
    return vault.createFile(title, dir);
  });

  ipcMain.handle(IPC.FILE_MOVE, async (_event, relativePath: string, targetDir: string) => {
    return vault.moveFile(relativePath, targetDir);
  });

  ipcMain.handle(IPC.FILE_RENAME, async (_event, relativePath: string, newTitle: string) => {
    return vault.renameFile(relativePath, newTitle);
  });

  ipcMain.handle(IPC.FILE_DELETE, async (_event, relativePath: string) => {
    await vault.deleteFile(relativePath);
  });

  // ─── Folders ─────────────────────────────────────────────────────────────
  ipcMain.handle(IPC.FOLDER_CREATE, async (_event, parent: string, name: string) => {
    return vault.createFolder(parent, name);
  });

  ipcMain.handle(IPC.FOLDER_LIST, async () => {
    return vault.listFolders();
  });

  // ─── Frontmatter patch ───────────────────────────────────────────────────
  ipcMain.handle(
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
  ipcMain.handle(IPC.VAULT_GET_BACKLINKS, async (_event, noteId: string) => {
    return vault.getIndex()?.getBacklinks(noteId) ?? [];
  });

  ipcMain.handle(IPC.VAULT_GET_RELATIONSHIP_TYPES, async () => {
    return vault.getIndex()?.getRelationshipTypes() ?? [];
  });

  // ─── Image ───────────────────────────────────────────────────────────────
  ipcMain.handle(IPC.IMAGE_SAVE, async (_event, base64: string, ext: string, activePath: string) => {
    return vault.saveImage(base64, ext, activePath || 'untitled.md');
  });

  ipcMain.handle(IPC.IMAGE_READ, async (_event, notePath: string, src: string) => {
    return vault.readImage(notePath, src);
  });

  // ─── Links ───────────────────────────────────────────────────────────────
  ipcMain.handle(IPC.LINK_OPEN, async (_event, notePath: string, href: string) => {
    await vault.openLink(notePath, href);
  });

  ipcMain.handle(IPC.LINK_PICK_FILE, async (_event, notePath: string) => {
    return vault.pickFileLink(notePath);
  });

  ipcMain.handle(IPC.LINK_FOR_FILE, async (_event, notePath: string, absolutePath: string) => {
    return vault.linkForFile(notePath, absolutePath);
  });

  // ─── Sync / conflict resolution ──────────────────────────────────────────
  ipcMain.handle(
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

  ipcMain.handle(
    IPC.SYNC_CREATE_CONFLICT_FROM_EXTERNAL,
    async (_event, notePath: string, timestamp: string) => {
      return vault.createConflictFromExternal(notePath, timestamp);
    }
  );

  // ─── Sync — server mode (M7) ──────────────────────────────────────────────
  ipcMain.handle(IPC.SYNC_GET_CONFIG, async () => {
    const root = vault.getVaultRoot();
    return root ? settings.getSyncConfig(root) : null;
  });

  ipcMain.handle(IPC.SYNC_SET_CONFIG, async (_event, config: SyncSettings) => {
    const root = vault.getVaultRoot();
    if (!root) throw new Error('No vault open');
    await settings.setSyncConfig(root, config);
    vault.applySyncConfig(config);
  });

  ipcMain.handle(IPC.SYNC_TEST_CONNECTION, async (_event, url: string, token: string) => {
    return syncManager.testConnection(url, token);
  });

  ipcMain.handle(IPC.SYNC_FORCE_SYNC, async (_event, remind?: boolean) => {
    await syncManager.forceSync(remind);
  });

  // ─── Export ──────────────────────────────────────────────────────────────
  ipcMain.handle(IPC.EXPORT_ZIP, async () => {
    return vault.exportZip();
  });

  // ─── Import — Anytype (M8) ────────────────────────────────────────────────
  ipcMain.handle(IPC.IMPORT_ANYTYPE_PICK, async () => {
    // E2E injection: skip the native dialog when a fixture path is provided.
    const injected = process.env['E2E_IMPORT_ZIP'];
    if (injected) return injected;
    const result = await showOpenDialog({
      title: 'Import from Anytype',
      properties: ['openFile'],
      filters: [{ name: 'Anytype export', extensions: ['zip'] }],
    });
    return result.canceled ? null : (result.filePaths[0] ?? null);
  });

  ipcMain.handle(IPC.IMPORT_ANYTYPE_PREVIEW, async (_event, filePath: string) => {
    return vault.importAnytypePreview(filePath);
  });

  ipcMain.handle(IPC.IMPORT_ANYTYPE_RUN, async (_event, filePath: string) => {
    return vault.importAnytypeRun(filePath);
  });
}
