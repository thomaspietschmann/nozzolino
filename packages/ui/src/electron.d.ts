import type { IpcChannel } from '@notes-app/common';

declare global {
  interface Window {
    electronAPI: {
      invoke: <T = unknown>(channel: IpcChannel, ...args: unknown[]) => Promise<T>;
      on: (channel: IpcChannel, handler: (...args: unknown[]) => void) => () => void;
      e2eVaultPath: string | null;
      platform: string;
      /** Desktop only: the OS can hand Markdown files to the app. */
      opensFiles?: boolean;
      /** Desktop only: absolute path of a file dropped from the OS. */
      getPathForFile?: (file: File) => string;
    };
  }
}

export {};
