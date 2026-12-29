import { app, BrowserWindow, dialog, ipcMain, shell } from 'electron';
import { join } from 'path';
import { registerIpcHandlers } from './ipc';
import { setMainWindow } from './mainWindow';
import { closeVault } from './vaultManager';
import { installFlushOnClose } from './flushOnClose.js';

// In E2E mode hide the window so it does not pop up on the user's screen.
// Playwright can still interact with hidden windows via webContents.
// E2E_USER_DATA alone starts the app like a user does, without opening a given vault.
const isE2E = !!(process.env['E2E_VAULT_PATH'] || process.env['E2E_USER_DATA']);

// Isolate persisted config (settings.json, sync-etag-cache.json) during E2E so
// tests never read or clobber the user's real app data. Must run before any
// app.getPath('userData') call (store.ts / etagCacheStore.ts compute paths at import).
if (isE2E && process.env['E2E_USER_DATA']) {
  app.setPath('userData', process.env['E2E_USER_DATA']);
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1200,
    height: 800,
    minWidth: 760,
    minHeight: 480,
    backgroundColor: '#09090b', // zinc-950
    titleBarStyle: 'hiddenInset',
    show: !isE2E,
    webPreferences: {
      preload: join(import.meta.dirname, '../preload/index.mjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  setMainWindow(win);
  // Without a window nobody can see sync problems; a new window reopens the vault.
  win.on('closed', () => void closeVault());
  installFlushOnClose(win, {
    app,
    ipcMain,
    confirmDiscard: async () => {
      if (isE2E) {
        // Nobody can answer a dialog of a hidden window.
        console.error('[flush] pending changes could not be saved');
        return true;
      }
      const { response } = await dialog.showMessageBox(win, {
        type: 'warning',
        message: 'Your latest changes could not be saved.',
        detail: 'If you close the window now, they are lost.',
        buttons: ['Keep editing', 'Close without saving'],
        defaultId: 0,
        cancelId: 0,
      });
      return response === 1;
    },
  });

  // Open external links in default browser, not inside Electron
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^(https?|mailto):/i.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });

  if (process.env['ELECTRON_RENDERER_URL']) {
    void win.loadURL(process.env['ELECTRON_RENDERER_URL']);
  } else {
    void win.loadFile(join(import.meta.dirname, '../renderer/index.html'));
  }

  return win;
}

app.whenReady().then(() => {
  // Once per process: ipcMain.handle throws when a channel is registered twice.
  registerIpcHandlers();
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
