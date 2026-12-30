import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { app, ipcMain, session } from 'electron';
import type { IpcMain, IpcMainInvokeEvent } from 'electron';

/**
 * The only page that may be shown in the window and talk to the main process. A packaged app
 * ignores the address of the dev server.
 */
export const APP_PAGE_URL =
  (!app.isPackaged && process.env['ELECTRON_RENDERER_URL']) ||
  pathToFileURL(join(import.meta.dirname, '../renderer/index.html')).href;

export function isAppPage(url: string | undefined): boolean {
  if (!url || !URL.canParse(url)) return false;
  const [page, expected] = [new URL(url), new URL(APP_PAGE_URL)];
  return page.protocol === expected.protocol && page.host === expected.host && page.pathname === expected.pathname;
}

/**
 * Keeps other pages out of the window: whatever is loaded there gets the preload script and
 * with it access to the files.
 */
export function guardWindows(): void {
  app.on('web-contents-created', (_event, contents) => {
    const guard = (event: { preventDefault: () => void; url: string }) => {
      if (!isAppPage(event.url)) event.preventDefault();
    };
    contents.on('will-navigate', guard);
    contents.on('will-redirect', guard);
    contents.on('will-attach-webview', (event) => event.preventDefault());
  });
}

/** The app needs no camera, location, notifications and so on. To be called once it is ready. */
export function denyPermissions(): void {
  session.defaultSession.setPermissionRequestHandler((_contents, _permission, allow) => allow(false));
  session.defaultSession.setPermissionCheckHandler(() => false);
}

/** `ipcMain.handle` that only answers the page of the app. */
export const handle: IpcMain['handle'] = (channel, listener) =>
  ipcMain.handle(channel, (event: IpcMainInvokeEvent, ...args: unknown[]) => {
    if (!isAppPage(event.senderFrame?.url)) throw new Error('Not allowed for this page');
    return listener(event, ...args) as unknown;
  });
