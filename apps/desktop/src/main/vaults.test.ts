/** Switching between vaults in the main process. */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdir, mkdtemp, readFile, rename, rm, stat, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { IPC } from '@notes-app/common';

let base = '';
type Handler = (event: unknown, ...args: unknown[]) => Promise<unknown>;
const handlers = new Map<string, Handler>();
let picked: string[] = [];
let dialogOptions: { defaultPath?: string } = {};
/** Files that were opened with their app, and the answer to the question before that. */
const opened: string[] = [];
let answer = 1;
let questions = 0;
/** A keyring that "encrypts" by reversing; null: there is none. */
let keyring: 'kwallet6' | 'basic_text' | null = null;
const reverse = (text: string) => [...text].reverse().join('');
vi.mock('electron', () => ({
  app: { getPath: (name: string) => join(base, name), isPackaged: true, isReady: () => true },
  safeStorage: {
    isAsyncEncryptionAvailable: async () => keyring !== null,
    getSelectedStorageBackend: () => keyring,
    encryptStringAsync: async (text: string) => Buffer.from(reverse(text)),
    decryptStringAsync: async (data: Buffer) => {
      if (!keyring) throw new Error('locked');
      return { result: reverse(data.toString()) };
    },
  },
  dialog: {
    showOpenDialog: async (_win: unknown, options: typeof dialogOptions) => {
      dialogOptions = options;
      return { canceled: false, filePaths: picked };
    },
    showMessageBox: async () => {
      questions++;
      return { response: answer };
    },
  },
  shell: { openPath: async (path: string) => (opened.push(path), '') },
  ipcMain: { handle: (channel: string, handler: Handler) => void handlers.set(channel, handler) },
}));

const vault = await import('./vaultManager.js');
const { setMainWindow } = await import('./mainWindow.js');
const { APP_PAGE_URL } = await import('./appPage.js');
const { registerIpcHandlers } = await import('./ipc/index.js');
registerIpcHandlers();
const page = { senderFrame: { url: APP_PAGE_URL } };
const invoke = async (channel: string, ...args: unknown[]) => handlers.get(channel)!(page, ...args);

/** The user chooses the folder, then the page opens or inspects it. */
const chosen = async (channel: string, path: string) => {
  picked = [path];
  await invoke(IPC.DIALOG_OPEN_FOLDER);
  return invoke(channel, path);
};
const openVault = (path: string) => chosen(IPC.VAULT_OPEN, path);
const inspect = (path: string) => chosen(IPC.VAULT_INSPECT, path);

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
  // A stopped sync pass may still finish writing its cache into this folder.
  await rm(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

describe('requests of the page', () => {
  it('are refused for any other page', async () => {
    await openVault(dir('one'));
    for (const url of [undefined, 'https://example.com/', 'file:///tmp/dropped.html', 'about:blank']) {
      const event = { senderFrame: url ? { url } : null };
      expect(() => handlers.get(IPC.FILE_READ)!(event, 'Note.md'), url).toThrow('Not allowed');
      expect(() => handlers.get(IPC.SYNC_GET_CONFIG)!(event), url).toThrow('Not allowed');
    }
    const inPage = { senderFrame: { url: `${APP_PAGE_URL}#section` } };
    expect(await handlers.get(IPC.FILE_READ)!(inPage, 'Note.md')).toBe('one');
  });

  it('cannot open folders and archives that the user has not chosen', async () => {
    await mkdir(dir('private'));
    await expect(invoke(IPC.VAULT_OPEN, dir('private'))).rejects.toThrow('Not chosen');
    await expect(invoke(IPC.VAULT_INSPECT, dir('private'))).rejects.toThrow('Not chosen');
    await expect(invoke(IPC.IMPORT_ANYTYPE_PREVIEW, dir('x.zip'))).rejects.toThrow('Not chosen');
    await expect(invoke(IPC.IMPORT_ANYTYPE_RUN, dir('x.zip'))).rejects.toThrow('Not chosen');
  });
});

describe('links to files of the vault', () => {
  it('open at once for documents and after a question for anything that may run', async () => {
    await openVault(dir('one'));
    opened.length = questions = 0;
    answer = 1; // cancel
    await invoke(IPC.LINK_OPEN, 'Note.md', 'report.PDF');
    expect([opened, questions]).toEqual([[join(dir('one'), 'report.PDF')], 0]);
    const risky = ['a.html', 'a.svg', 'a.desktop', 'a.deb', 'a.flatpakref', 'a.sh', 'a.exe', 'a.pdf.', 'a'];
    for (const name of risky) await invoke(IPC.LINK_OPEN, 'Note.md', name);
    expect([opened.length, questions]).toEqual([1, risky.length]);
    answer = 0;
    await invoke(IPC.LINK_OPEN, 'Note.md', 'a.html');
    expect(opened[1]).toBe(join(dir('one'), 'a.html'));
  });
});

describe('the sync token', () => {
  const file = () => readFile(join(dir('userData'), 'settings.json'), 'utf8');
  const server = { syncMode: 'server', serverUrl: 'http://127.0.0.1:1', syncToken: 'top-secret' };
  afterEach(() => void (keyring = null));

  it('is encrypted with the keyring', async () => {
    keyring = 'kwallet6';
    await openVault(dir('one'));
    await invoke(IPC.SYNC_SET_CONFIG, server);
    expect(await file()).not.toContain('top-secret');
    expect(await invoke(IPC.SYNC_GET_CONFIG)).toEqual(server);
    // Other settings leave it alone, also while the keyring is locked.
    keyring = null;
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await openVault(dir('two'));
    await openVault(dir('one'));
    expect(await invoke(IPC.SYNC_GET_CONFIG)).toEqual({ syncMode: 'server', serverUrl: server.serverUrl });
    keyring = 'kwallet6';
    expect(await invoke(IPC.SYNC_GET_CONFIG)).toEqual(server);
  });

  it('survives a change of the settings while the keyring is locked', async () => {
    keyring = 'kwallet6';
    await openVault(dir('one'));
    await invoke(IPC.SYNC_SET_CONFIG, server);
    keyring = null;
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await invoke(IPC.SYNC_SET_CONFIG, { ...server, syncMode: 'none', syncToken: '' });
    keyring = 'kwallet6';
    expect(await invoke(IPC.SYNC_GET_CONFIG)).toEqual({ ...server, syncMode: 'none' });
    // Removing it on purpose works, and another server never gets it.
    await invoke(IPC.SYNC_SET_CONFIG, { ...server, syncToken: '' });
    expect(await invoke(IPC.SYNC_GET_CONFIG)).toEqual({ ...server, syncToken: '' });
    await invoke(IPC.SYNC_SET_CONFIG, server);
    keyring = null;
    await invoke(IPC.SYNC_SET_CONFIG, { ...server, serverUrl: 'http://127.0.0.1:2', syncToken: '' });
    expect(await file()).not.toContain('encryptedToken');
  });

  it('of an earlier version is encrypted at the next start', async () => {
    await openVault(dir('one'));
    await invoke(IPC.SYNC_SET_CONFIG, server);
    expect(await file()).toContain('top-secret');
    keyring = 'kwallet6';
    await openVault(dir('one'));
    expect(await file()).not.toContain('top-secret');
    expect(await invoke(IPC.SYNC_GET_CONFIG)).toEqual(server);
  });

  it.runIf(process.platform !== 'win32')('is in a file that only the user can read', async () => {
    await openVault(dir('one'));
    await invoke(IPC.SYNC_SET_CONFIG, server);
    expect((await stat(join(dir('userData'), 'settings.json'))).mode & 0o777).toBe(0o600);
  });
});

describe('vaults in the main process', () => {
  it('starts to look for a vault in the documents, not in the downloads', async () => {
    picked = [dir('one')];
    expect(await invoke(IPC.DIALOG_OPEN_FOLDER)).toBe(dir('one'));
    expect(dialogOptions.defaultPath).toBe(dir('documents'));
  });

  it('inspects a folder until it has been opened once', async () => {
    expect(await inspect(dir('one'))).toMatchObject({ noteCount: 1 });
    await openVault(dir('one'));
    expect(await inspect(dir('one'))).toBeNull();
  });

  it('links a chosen file relative to the note, and explains links made on a phone', async () => {
    await openVault(dir('one'));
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
    await openVault(dir('one'));
    await expect(openVault(dir('gone'))).rejects.toThrow('ENOENT');
    expect(await invoke(IPC.FILE_READ, 'Note.md')).toBe('one');
    expect(await invoke(IPC.VAULT_GET_RECENT)).toHaveLength(1);
  });

  it('a file deleted just before the switch does not vanish from the next vault', async () => {
    await openVault(dir('one'));
    await new Promise((r) => setTimeout(r, 300)); // let the watcher start
    await rename(join(dir('one'), 'Note.md'), join(dir('one'), 'Note.txt'));
    await new Promise((r) => setTimeout(r, 500));
    await openVault(dir('two'));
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
    await openVault(dir('two'));
    expect(await invoke(IPC.SYNC_GET_CONFIG)).toEqual({ syncMode: 'syncthing' });
    await invoke(IPC.SYNC_SET_CONFIG, { syncMode: 'none' });
    await openVault(dir('one'));
    expect(await invoke(IPC.SYNC_GET_CONFIG)).toEqual(server);
    await openVault(dir('two'));
    expect(await invoke(IPC.SYNC_GET_CONFIG)).toEqual({ syncMode: 'none' });
  });

  it('creates folders, creates notes in them and moves notes', async () => {
    await openVault(dir('one'));
    expect(await invoke(IPC.FOLDER_CREATE, '', 'work')).toBe('work');
    expect(await invoke(IPC.FOLDER_LIST)).toEqual(['work']);
    expect(await invoke(IPC.FILE_CREATE, 'New', 'work')).toMatchObject({ path: 'work/New.md' });
    expect(await invoke(IPC.FILE_MOVE, 'Note.md', 'work')).toMatchObject({
      renamed: { path: 'work/Note.md' },
    });
    expect(await invoke(IPC.FILE_READ, 'work/Note.md')).toBe('one');
  });
});
