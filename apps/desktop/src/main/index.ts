import { app, BrowserWindow, dialog, ipcMain, shell } from 'electron';
import { join } from 'path';
import { APP_PAGE_URL, denyPermissions, guardWindows, handle } from './appPage.js';
import { registerIpcHandlers } from './ipc';
import { getMainWindow, setMainWindow } from './mainWindow';
import { closeVault } from './vaultManager';
import { installFlushOnClose } from './flushOnClose.js';
import { fileArgument, requestOpenFile } from './openFile.js';

// In E2E mode hide the window so it does not pop up on the user's screen.
// Playwright can still interact with hidden windows via webContents. Not on Linux:
// there the tests have a display of their own, and touch input needs a visible window.
// E2E_USER_DATA alone starts the app like a user does, without opening a given vault.
const isE2E = !!(process.env['E2E_VAULT_PATH'] || process.env['E2E_USER_DATA']);

// Isolate persisted config (settings.json, sync-etag-cache.json) during E2E so
// tests never read or clobber the user's real app data. Must run before any
// app.getPath('userData') call (store.ts / etagCacheStore.ts compute paths at import).
if (isE2E && process.env['E2E_USER_DATA']) {
  app.setPath('userData', process.env['E2E_USER_DATA']);
} else {
  // Where version 0.1.0 kept the settings, before the app had a product name.
  app.setPath('userData', join(app.getPath('appData'), '@notes-app/desktop'));
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1200,
    height: 800,
    minWidth: 760,
    minHeight: 480,
    backgroundColor: '#09090b', // zinc-950
    titleBarStyle: 'hiddenInset',
    show: !isE2E || process.platform === 'linux',
    // Alt shows it; the shortcuts of its entries keep working.
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(import.meta.dirname, '../preload/index.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  setMainWindow(win);
  // Without a window nobody can see sync problems; a new window reopens the vault.
  win.on('closed', () => void closeVault());
  installFlushOnClose(win, {
    app,
    ipcMain: { handle, removeHandler: (channel) => ipcMain.removeHandler(channel) },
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

  void win.loadURL(APP_PAGE_URL);

  return win;
}

function showWindow() {
  const win = getMainWindow();
  if (!win) {
    createWindow();
    return;
  }
  if (isE2E) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

function start() {
  guardWindows();
  const startFile = fileArgument(process.argv, process.cwd());
  if (startFile) requestOpenFile(startFile);

  app.on('second-instance', (_event, argv, workingDirectory, data) => {
    if (!app.isReady()) return;
    showWindow();
    // Chromium may rewrite the argv it forwards, so the other instance parses its own.
    const file =
      (data as { file?: string | null } | null)?.file ?? fileArgument(argv, workingDirectory);
    if (file) requestOpenFile(file);
  });

  void app.whenReady().then(() => {
    // Once per process: ipcMain.handle throws when a channel is registered twice.
    registerIpcHandlers();
    denyPermissions();
    createWindow();

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
}

// One instance per user data folder: a second one hands its file to the first.
// E2E runs without a data folder of their own must not collide with a running app.
const locks = !isE2E || !!process.env['E2E_USER_DATA'];
if (!locks || app.requestSingleInstanceLock({ file: fileArgument(process.argv, process.cwd()) })) {
  start();
} else {
  app.quit();
}
