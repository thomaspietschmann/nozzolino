import { describe, it, expect, vi } from 'vitest';
import { EventEmitter } from 'node:events';

class FakeWindow extends EventEmitter {
  static open: FakeWindow[] = [];
  static getAllWindows(): FakeWindow[] {
    return FakeWindow.open;
  }
  loaded = false;
  webContents = { setWindowOpenHandler: () => {}, send: () => {} };
  constructor() {
    super();
    FakeWindow.open.push(this);
  }
  isDestroyed(): boolean {
    return !FakeWindow.open.includes(this);
  }
  async loadFile(): Promise<void> {
    this.loaded = true;
  }
  closeByUser(): void {
    FakeWindow.open = FakeWindow.open.filter((w) => w !== this);
    this.emit('closed');
  }
}

const channels = new Set<string>();
const app = Object.assign(new EventEmitter(), {
  whenReady: () => Promise.resolve(),
  getPath: () => '/nonexistent',
  setPath: () => {},
  quit: () => {},
  isReady: () => true,
  requestSingleInstanceLock: () => true,
});

vi.mock('electron', () => ({
  app,
  BrowserWindow: FakeWindow,
  dialog: {},
  shell: {},
  ipcMain: {
    handle: (channel: string) => {
      // Same behaviour as Electron.
      if (channels.has(channel)) throw new Error(`second handler for '${channel}'`);
      channels.add(channel);
    },
    removeHandler: (channel: string) => void channels.delete(channel),
  },
}));

describe('main window', () => {
  it('can be reopened from the dock after it was closed (macOS)', async () => {
    const { getMainWindow } = await import('./mainWindow.js');
    await import('./index.js');
    await vi.waitFor(() => expect(FakeWindow.open).toHaveLength(1));
    const first = FakeWindow.open[0]!;
    expect(getMainWindow()).toBe(first);

    first.closeByUser();
    expect(getMainWindow()).toBeNull();

    app.emit('activate');
    expect(FakeWindow.open).toHaveLength(1);
    expect(FakeWindow.open[0]!.loaded).toBe(true);
    expect(getMainWindow()).toBe(FakeWindow.open[0]);
  });
});
