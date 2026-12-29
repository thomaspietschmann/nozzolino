import { contextBridge, ipcRenderer, webUtils } from 'electron';
import type { IpcChannel } from '@notes-app/common';

contextBridge.exposeInMainWorld('electronAPI', {
  e2eVaultPath: process.env['E2E_VAULT_PATH'] ?? null,
  platform: process.platform,
  /** The OS can hand Markdown files to this app. */
  opensFiles: true,

  /** Absolute path of a file dropped from the OS; empty if it has none. */
  getPathForFile(file: File): string {
    return webUtils.getPathForFile(file);
  },

  invoke<T = unknown>(channel: IpcChannel, ...args: unknown[]): Promise<T> {
    return ipcRenderer.invoke(channel, ...args) as Promise<T>;
  },

  on(channel: IpcChannel, handler: (...args: unknown[]) => void): () => void {
    const listener = (_event: Electron.IpcRendererEvent, ...args: unknown[]) =>
      handler(...args);
    ipcRenderer.on(channel, listener);
    return () => ipcRenderer.off(channel, listener);
  },
});
