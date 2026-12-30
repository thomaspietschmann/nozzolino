import { describe, it, expect, vi } from 'vitest';
import { IPC } from '@notes-app/common';

const appListeners = vi.hoisted(() => new Map<string, () => void>());

vi.mock('@capacitor/core', () => ({
  Capacitor: { isNativePlatform: () => true, getPlatform: () => 'android' },
  registerPlugin: () => ({ addListener: async () => {} }),
}));
vi.mock('@capacitor/app', () => ({
  App: {
    addListener: async (event: string, handler: () => void) => {
      appListeners.set(event, handler);
      return { remove: vi.fn() };
    },
  },
}));

describe('backgrounding the app', () => {
  it('asks the UI to save pending edits', async () => {
    vi.stubGlobal('window', {});
    const { installBridge } = await import('./bridge.js');
    installBridge();
    const { electronAPI } = window as unknown as {
      electronAPI: {
        on: (channel: string, handler: () => void) => () => void;
        invoke: (channel: string, ...args: unknown[]) => Promise<unknown>;
      };
    };
    const onFlush = vi.fn();
    electronAPI.on(IPC.APP_FLUSH_REQUEST, onFlush);

    appListeners.get('pause')!();

    expect(onFlush).toHaveBeenCalledTimes(1);
    await expect(electronAPI.invoke(IPC.APP_FLUSH_DONE, true)).resolves.toBeUndefined();
  });
});
