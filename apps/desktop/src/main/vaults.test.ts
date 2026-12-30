/** Switching between vaults in the main process. */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdir, mkdtemp, rename, rm, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { IPC } from '@notes-app/common';

let base = '';
type Handler = (event: unknown, ...args: unknown[]) => Promise<unknown>;
const handlers = new Map<string, Handler>();
let picked: string[] = [];
let dialogOptions: { defaultPath?: string } = {};
vi.mock('electron', () => ({
  app: { getPath: (name: string) => join(base, name) },
  dialog: {
    showOpenDialog: async (_win: unknown, options: typeof dialogOptions) => {
      dialogOptions = options;
      return { canceled: false, filePaths: picked };
    },
  },
  shell: {},
  ipcMain: { handle: (channel: string, handler: Handler) => void handlers.set(channel, handler) },
}));

const vault = await import('./vaultManager.js');
const { setMainWindow } = await import('./mainWindow.js');
const { registerIpcHandlers } = await import('./ipc/index.js');
registerIpcHandlers();
const invoke = (channel: string, ...args: unknown[]) => handlers.get(channel)!(null, ...args);

let sent: { channel: string; payload: { event?: string; relativePath?: string } }[];
const dir = (name: string) => join(base, name);

beforeEach(async () => {
  base = await mkdtemp(join(tmpdir(), 'vaults-'));
  await mkdir(join(base, 'userData'));
  for (const name of ['one', 'two']) {
    await mkdir(dir(name));
    await writeFile(join(dir(name), 'Note.md'), name);
  }
  sent = [];
  setMainWindow({
    isDestroyed: () => false,
    on: () => {},
    webContents: { send: (channel: string, payload: never) => void sent.push({ channel, payload }) },
  } as unknown as Parameters<typeof setMainWindow>[0]);
});
afterEach(async () => {
  await vault.closeVault();
  await rm(base, { recursive: true, force: true });
});

describe('vaults in the main process', () => {
  it('starts to look for a vault in the documents, not in the downloads', async () => {
    picked = [dir('one')];
    expect(await invoke(IPC.DIALOG_OPEN_FOLDER)).toBe(dir('one'));
    expect(dialogOptions.defaultPath).toBe(dir('documents'));
  });

  it('inspects a folder until it has been opened once', async () => {
    expect(await invoke(IPC.VAULT_INSPECT, dir('one'))).toMatchObject({ noteCount: 1 });
    await invoke(IPC.VAULT_OPEN, dir('one'));
    expect(await invoke(IPC.VAULT_INSPECT, dir('one'))).toBeNull();
  });

  it('links a chosen file relative to the note, and explains links made on a phone', async () => {
    await invoke(IPC.VAULT_OPEN, dir('one'));
    picked = [dir('My (1).pdf')];
    expect(await invoke(IPC.LINK_PICK_FILE, 'sub/Note.md')).toEqual({
      name: 'My (1).pdf',
      href: '../../My%20%281%29.pdf',
    });
    picked = [];
    expect(await invoke(IPC.LINK_PICK_FILE, 'Note.md')).toBeNull();
    await expect(invoke(IPC.LINK_OPEN, 'Note.md', 'content://x/document/1')).rejects.toThrow('on the phone');
  });

  it('a missing folder is an error and leaves the open vault alone', async () => {
    await invoke(IPC.VAULT_OPEN, dir('one'));
    await expect(invoke(IPC.VAULT_OPEN, dir('gone'))).rejects.toThrow('ENOENT');
    expect(await invoke(IPC.FILE_READ, 'Note.md')).toBe('one');
    expect(await invoke(IPC.VAULT_GET_RECENT)).toHaveLength(1);
  });

  it('a file deleted just before the switch does not vanish from the next vault', async () => {
    await invoke(IPC.VAULT_OPEN, dir('one'));
    await new Promise((r) => setTimeout(r, 300)); // let the watcher start
    await rename(join(dir('one'), 'Note.md'), join(dir('one'), 'Note.txt'));
    await new Promise((r) => setTimeout(r, 500));
    await invoke(IPC.VAULT_OPEN, dir('two'));
    await new Promise((r) => setTimeout(r, 2200)); // longer than the rename window
    expect(sent.filter((s) => s.payload.event === 'unlink')).toEqual([]);
    expect(vault.getIndex()!.getNoteByPath('Note.md')).toBeDefined();
    await unlink(join(dir('one'), 'Note.txt'));
  });

  it('keeps sync settings per vault; former shared ones belong to the vault used last', async () => {
    const server = { syncMode: 'server', serverUrl: 'http://127.0.0.1:1', syncToken: '' };
    await writeFile(
      join(base, 'userData', 'settings.json'),
      JSON.stringify({ recentVaults: [{ path: dir('one'), name: 'one', lastOpened: '' }], sync: server }),
    );
    await invoke(IPC.VAULT_OPEN, dir('two'));
    expect(await invoke(IPC.SYNC_GET_CONFIG)).toEqual({ syncMode: 'syncthing' });
    await invoke(IPC.SYNC_SET_CONFIG, { syncMode: 'none' });
    await invoke(IPC.VAULT_OPEN, dir('one'));
    expect(await invoke(IPC.SYNC_GET_CONFIG)).toEqual(server);
    await invoke(IPC.VAULT_OPEN, dir('two'));
    expect(await invoke(IPC.SYNC_GET_CONFIG)).toEqual({ syncMode: 'none' });
  });

  it('creates folders, creates notes in them and moves notes', async () => {
    await invoke(IPC.VAULT_OPEN, dir('one'));
    expect(await invoke(IPC.FOLDER_CREATE, '', 'work')).toBe('work');
    expect(await invoke(IPC.FOLDER_LIST)).toEqual(['work']);
    expect(await invoke(IPC.FILE_CREATE, 'New', 'work')).toMatchObject({ path: 'work/New.md' });
    expect(await invoke(IPC.FILE_MOVE, 'Note.md', 'work')).toMatchObject({
      renamed: { path: 'work/Note.md' },
    });
    expect(await invoke(IPC.FILE_READ, 'work/Note.md')).toBe('one');
  });
});
