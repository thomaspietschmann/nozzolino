import type { App, BrowserWindow, IpcMain } from 'electron';
import { IPC } from '@notes-app/common';

/** How long the renderer may take to save before the user is asked. */
const FLUSH_TIMEOUT_MS = 5_000;

export interface FlushOnCloseDeps {
  app: Pick<App, 'on' | 'off' | 'quit'>;
  ipcMain: Pick<IpcMain, 'handle' | 'removeHandler'>;
  /** Asks whether to close although changes could not be saved. */
  confirmDiscard: () => Promise<boolean>;
  timeoutMs?: number;
}

/**
 * Delays closing the window (and quitting the app) until the renderer has saved
 * pending editor changes. Async IPC from `beforeunload` alone is not reliable.
 */
export function installFlushOnClose(win: BrowserWindow, deps: FlushOnCloseDeps): void {
  const { app, ipcMain, confirmDiscard, timeoutMs = FLUSH_TIMEOUT_MS } = deps;
  let state: 'open' | 'flushing' | 'closable' = 'open';
  let quitting = false;
  let finishFlush: ((saved: boolean) => void) | null = null;

  const onBeforeQuit = () => {
    quitting = true;
  };
  app.on('before-quit', onBeforeQuit);
  ipcMain.handle(IPC.APP_FLUSH_DONE, (_event, saved: boolean) => finishFlush?.(saved));

  const requestFlush = () =>
    new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => finishFlush?.(false), timeoutMs);
      finishFlush = (saved) => {
        clearTimeout(timer);
        finishFlush = null;
        resolve(saved);
      };
      win.webContents.send(IPC.APP_FLUSH_REQUEST);
    });

  win.on('close', (event) => {
    // Nothing can be pending while the page is still loading or after it crashed.
    const { webContents } = win;
    if (state === 'closable' || webContents.isCrashed() || webContents.isLoadingMainFrame()) return;

    event.preventDefault();
    if (state === 'flushing') return;
    state = 'flushing';
    void (async () => {
      const mayClose = (await requestFlush()) || (await confirmDiscard());
      if (!mayClose) {
        state = 'open';
        quitting = false;
        return;
      }
      state = 'closable';
      // preventDefault() also cancelled a running quit, so start it again.
      if (quitting) app.quit();
      else win.close();
    })();
  });

  win.on('closed', () => {
    app.off('before-quit', onBeforeQuit);
    ipcMain.removeHandler(IPC.APP_FLUSH_DONE);
  });
}
