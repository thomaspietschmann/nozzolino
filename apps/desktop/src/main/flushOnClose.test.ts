import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { EventEmitter } from 'node:events';
import type { BrowserWindow } from 'electron';
import { IPC } from '@notes-app/common';
import { installFlushOnClose } from './flushOnClose.js';

function setup(confirm = false) {
  const handlers = new Map<string, (event: unknown, saved: boolean) => void>();
  const send = vi.fn();
  let closed = false;
  const win = Object.assign(new EventEmitter(), {
    webContents: { send, isCrashed: () => false, isLoadingMainFrame: () => false },
    close: () => {
      const event = { prevented: false, preventDefault: () => (event.prevented = true) };
      win.emit('close', event);
      if (!event.prevented) {
        closed = true;
        win.emit('closed');
      }
    },
  });
  const app = Object.assign(new EventEmitter(), {
    quit: vi.fn(() => {
      app.emit('before-quit');
      win.close();
    }),
  });
  const confirmDiscard = vi.fn(async () => confirm);
  installFlushOnClose(win as unknown as BrowserWindow, {
    app: app as never,
    ipcMain: {
      handle: (channel: string, fn: never) => void handlers.set(channel, fn),
      removeHandler: (channel: string) => void handlers.delete(channel),
    },
    confirmDiscard,
    timeoutMs: 100,
  });
  const answer = (saved: boolean) => handlers.get(IPC.APP_FLUSH_DONE)!(null, saved);
  return { win, app, send, confirmDiscard, handlers, answer, isClosed: () => closed };
}

const settle = () => vi.advanceTimersByTimeAsync(0);

describe('installFlushOnClose', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it('closes only after the renderer has saved', async () => {
    const t = setup();
    t.win.close();
    t.win.close(); // impatient second click
    expect(t.send).toHaveBeenCalledTimes(1);
    expect(t.send).toHaveBeenCalledWith(IPC.APP_FLUSH_REQUEST);
    expect(t.isClosed()).toBe(false);

    t.answer(true);
    await settle();
    expect(t.isClosed()).toBe(true);
    expect(t.app.quit).not.toHaveBeenCalled();
    expect(t.handlers.size).toBe(0);
  });

  it('resumes quitting after the save', async () => {
    const t = setup();
    t.app.quit();
    expect(t.isClosed()).toBe(false);
    t.answer(true);
    await settle();
    expect(t.app.quit).toHaveBeenCalledTimes(2);
    expect(t.isClosed()).toBe(true);
  });

  it('keeps the window open when saving failed and the user wants to keep editing', async () => {
    const t = setup(false);
    t.win.close();
    t.answer(false);
    await settle();
    expect(t.confirmDiscard).toHaveBeenCalledTimes(1);
    expect(t.isClosed()).toBe(false);

    // A later attempt asks the renderer again.
    t.win.close();
    expect(t.send).toHaveBeenCalledTimes(2);
  });

  it('asks the user when the renderer does not answer in time', async () => {
    const t = setup(true);
    t.win.close();
    await vi.advanceTimersByTimeAsync(100);
    expect(t.confirmDiscard).toHaveBeenCalledTimes(1);
    expect(t.isClosed()).toBe(true);
  });
});
