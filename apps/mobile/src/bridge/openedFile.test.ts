/** Markdown files from other apps, links to files outside the vault, the Back button. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryVaultFS } from '@notes-app/vault';
import { bytesToBase64 } from '@notes-app/common';
import { likelyPathInFolder, pathInFolder } from './safUri.js';

const STORAGE = 'content://com.android.externalstorage.documents';
const VAULT = `${STORAGE}/tree/primary%3ADocs%2FNotes`;
const OTHER = `${STORAGE}/tree/primary%3AOther`;
const inStorage = (path: string) => `${STORAGE}/document/${encodeURIComponent(`primary:${path}`)}`;

let fs: MemoryVaultFS;
const appListeners = new Map<string, () => void>();
const minimizeApp = vi.fn(async () => {});
let onFileOpened: () => void = () => {};
const native = {
  setRoot: async () => {},
  getSavedFolder: async () => ({ uri: null }),
  pickFile: vi.fn(),
  openDocument: vi.fn(async () => {}),
  takeOpenedFile: vi.fn(),
  addListener: async (_event: string, handler: () => void) => {
    onFileOpened = handler;
  },
};

vi.mock('@capacitor/core', () => ({
  Capacitor: { isNativePlatform: () => true, getPlatform: () => 'android' },
  registerPlugin: () => ({ stop: async () => ({ idle: true }), setConfig: async () => {} }),
}));
vi.mock('@capacitor/app', () => ({
  App: {
    addListener: async (event: string, handler: () => void) => void appListeners.set(event, handler),
    minimizeApp,
  },
}));
vi.mock('../fs/CapacitorVaultFS.js', () => ({
  CapacitorVaultFS: class {
    constructor() {
      return fs;
    }
  },
  NativeVaultPlugin: native,
}));
vi.mock('../fs/CapacitorWatcher.js', () => ({ watchVaultByPoll: () => ({ close: () => {} }) }));

interface Api {
  invoke: (channel: string, ...args: unknown[]) => Promise<unknown>;
  on: (channel: string, handler: () => void) => void;
  opensFiles: boolean;
}
let api: Api;

beforeEach(async () => {
  fs = new MemoryVaultFS();
  fs.seed('sub/Note.md', '---\nid: n\ntags: []\n---\nin the vault\n');
  const storage = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => storage.get(k) ?? null,
    setItem: (k: string, v: string) => void storage.set(k, v),
    removeItem: (k: string) => void storage.delete(k),
  });
  vi.stubGlobal('window', { open: vi.fn() });
  vi.resetModules();
  vi.clearAllMocks();
  const { installBridge } = await import('./bridge.js');
  installBridge();
  api = (window as unknown as { electronAPI: Api }).electronAPI;
});
afterEach(() => vi.unstubAllGlobals());

const openVault = (uri = VAULT) => api.invoke('vault:open', uri);
const opened = (uri: string, content: string | Uint8Array, name = 'Note.md') => {
  const bytes = typeof content === 'string' ? new TextEncoder().encode(content) : content;
  native.takeOpenedFile.mockResolvedValueOnce({ file: { uri, name, base64: bytesToBase64(bytes) } });
  return api.invoke('app:openFileTake');
};

describe('paths of documents', () => {
  it.each([
    [VAULT, inStorage('Docs/Notes/sub/a b.md'), 'sub/a b.md'],
    [VAULT, `${VAULT}/document/primary%3ADocs%2FNotes%2Fa.md`, 'a.md'],
    [`${STORAGE}/tree/primary%3A`, inStorage('a.md'), 'a.md'],
    [VAULT, inStorage('Docs/Notes2/a.md'), null],
    [VAULT, inStorage('Docs/Notes'), null],
    [VAULT, 'content://com.other/document/primary%3ADocs%2FNotes%2Fa.md', null],
    ['content://p/tree/12', 'content://p/document/12%2F3', null],
  ])('%s, %s: %j', (folder, document, path) => {
    expect(pathInFolder(folder, document)).toBe(path);
  });

  it('are guessed from the addresses of file managers', () => {
    const uri = 'content://files.provider/file/storage/emulated/0/Docs/Notes/sub/a%20b.md';
    expect(likelyPathInFolder(VAULT, uri)).toBe('sub/a b.md');
    expect(likelyPathInFolder(OTHER, uri)).toBeNull();
  });
});

describe('a Markdown file from another app', () => {
  it('is announced to the page, which then takes it', async () => {
    const handler = vi.fn();
    api.on('app:openFileRequested', handler);
    onFileOpened();
    expect(handler).toHaveBeenCalled();
    expect(api.opensFiles).toBe(true);
    native.takeOpenedFile.mockResolvedValueOnce({ file: null });
    expect(await api.invoke('app:openFileTake')).toBeNull();
  });

  it('opens as a note of the vault it is in', async () => {
    await openVault(OTHER);
    await openVault();
    const note = { kind: 'note', vaultPath: VAULT, relativePath: 'sub/Note.md', needsConfirm: false };
    expect(await opened(inStorage('Docs/Notes/sub/Note.md'), 'x')).toEqual(note);
    expect(await opened(inStorage('Other/B.md'), 'x', 'B.md')).toEqual({
      ...note,
      vaultPath: OTHER,
      relativePath: 'B.md',
    });
    expect(await api.invoke('app:openFileNote', VAULT, 'sub/Note.md')).toMatchObject({ title: 'Note' });
    fs.seed('Late.md', 'not seen by the watcher yet');
    expect(await api.invoke('app:openFileNote', VAULT, 'Late.md')).toMatchObject({ title: 'Late' });
    await expect(api.invoke('app:openFileNote', OTHER, 'B.md')).rejects.toThrow('not open');
  });

  it('is found by its content if the address only looks like the vault', async () => {
    await openVault();
    const uri = 'content://files.provider/storage/emulated/0/Docs/Notes/sub/Note.md';
    const content = await fs.readFile('sub/Note.md');
    expect(await opened(uri, content)).toMatchObject({ kind: 'note', relativePath: 'sub/Note.md' });
    expect(await opened(uri, 'something else')).toEqual({ kind: 'copy', file: 'Note.md' });
  });

  it('is copied into the vault with its details, but never over a note', async () => {
    await openVault();
    const content = '---\nid: n\ntags: [a]\nsource: mail\n---\nfrom a mail\n';
    expect(await opened('content://mail/1', content)).toEqual({ kind: 'copy', file: 'Note.md' });
    expect(await api.invoke('app:openFileCopy')).toMatchObject({ path: 'Note 2.md', tags: ['a'] });
    const copy = await fs.readFile('Note 2.md');
    expect(copy).toContain('source: mail');
    expect(copy).toContain('from a mail\n');
    expect(copy).not.toContain('id: n\n');
    expect(await fs.readFile('sub/Note.md')).toContain('in the vault');
    await expect(api.invoke('app:openFileCopy')).rejects.toThrow('no file');
  });

  it('is refused without a vault or if it is not text', async () => {
    expect(await opened('content://mail/1', 'x')).toMatchObject({ kind: 'rejected' });
    await openVault();
    const binary = new Uint8Array([0xff, 0xfe, 0x00]);
    expect(await opened('content://mail/1', binary)).toMatchObject({ kind: 'rejected' });
  });
});

describe('links to files', () => {
  const pick = (uri: string | null) => {
    native.pickFile.mockResolvedValueOnce({ uri, name: 'a (1).pdf' });
    return api.invoke('link:pickFile', 'sub/Note.md');
  };

  it('are relative inside the vault and keep the address of the device outside', async () => {
    await openVault();
    expect(await pick(inStorage('Docs/Notes/files/a (1).pdf'))).toEqual({
      name: 'a (1).pdf',
      href: '../files/a%20%281%29.pdf',
    });
    const { href } = (await pick(inStorage('Download/a (1).pdf'))) as { href: string };
    expect(href).toBe(`${STORAGE}/document/primary%3ADownload%2Fa%20%281%29.pdf`);
    expect(await pick(null)).toBeNull();

    await api.invoke('link:open', 'sub/Note.md', href);
    expect(native.openDocument).toHaveBeenCalledWith({ uri: href });
  });

  it('say so if they lead out of the vault', async () => {
    await openVault();
    await expect(api.invoke('link:open', 'sub/Note.md', '../../x.pdf')).rejects.toThrow('outside the vault');
  });
});

describe('the Back button', () => {
  it('leaves the app only if there was nothing to close', async () => {
    const { handleBackButton } = await import('./backButton.js');
    const goBack = vi.fn(() => true);
    handleBackButton(goBack);
    appListeners.get('backButton')!();
    expect(minimizeApp).not.toHaveBeenCalled();
    goBack.mockReturnValue(false);
    appListeners.get('backButton')!();
    expect(minimizeApp).toHaveBeenCalledTimes(1);
  });
});
