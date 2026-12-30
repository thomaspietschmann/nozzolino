/** Opening, switching and remembering vaults on Android, where the plugin has one root. */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { MemoryVaultFS } from '@notes-app/vault';

/** Folder contents per SAF URI. A missing one is unreadable. */
const folders = new Map<string, MemoryVaultFS>();
const native = { root: '', saved: null as string | null };
/** Root when the watcher was started and when it was closed. */
const watchers: { root: string; closedAt?: string }[] = [];

const NativeVaultPlugin = {
  setRoot: async ({ uri }: { uri: string }) => {
    native.root = uri;
    native.saved = uri;
  },
  addListener: async () => {},
  getSavedFolder: async () => ({ uri: native.saved }),
  inspectFolder: vi.fn(async () => ({ noteCount: 3, isEmpty: false, complete: true })),
};

vi.mock('@capacitor/core', () => ({
  Capacitor: { isNativePlatform: () => true, getPlatform: () => 'android' },
  registerPlugin: () => ({ stop: async () => ({ idle: true }), setConfig: async () => {} }),
}));
vi.mock('@capacitor/app', () => ({
  App: { addListener: vi.fn().mockResolvedValue({ remove: vi.fn() }) },
}));
vi.mock('../fs/CapacitorVaultFS.js', () => ({
  // Like the real one: every call goes to whatever root is active at that time.
  CapacitorVaultFS: class {
    constructor() {
      return new Proxy(this, {
        get: (_target, method: string) => {
          if (method === 'then') return undefined;
          return async (...args: unknown[]) => {
            const fs = folders.get(native.root) as unknown as Record<string, (...a: unknown[]) => unknown>;
            if (!fs) throw new Error('Permission revoked');
            return fs[method]!(...args);
          };
        },
      });
    }
  },
  NativeVaultPlugin,
}));
vi.mock('../fs/CapacitorWatcher.js', () => ({
  watchVaultByPoll: vi.fn(() => {
    const watcher: (typeof watchers)[number] = { root: native.root };
    watchers.push(watcher);
    return { close: () => void (watcher.closedAt = native.root) };
  }),
}));

let invoke: (channel: string, ...args: unknown[]) => Promise<unknown>;
const storage = new Map<string, string>();

beforeEach(async () => {
  storage.clear();
  watchers.length = 0;
  folders.clear();
  for (const name of ['one', 'two']) {
    const fs = new MemoryVaultFS();
    fs.seed('Note.md', `in ${name}`);
    folders.set(`content://tree/primary%3ADocs%2F${name}`, fs);
  }
  Object.assign(native, { root: '', saved: null });
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => storage.get(k) ?? null,
    setItem: (k: string, v: string) => void storage.set(k, v),
    removeItem: (k: string) => void storage.delete(k),
  });
  vi.stubGlobal('window', {});
  vi.resetModules();
  const { installBridge } = await import('./bridge.js');
  installBridge();
  invoke = (window as unknown as { electronAPI: { invoke: typeof invoke } }).electronAPI.invoke;
});
afterEach(() => vi.unstubAllGlobals());

const ONE = 'content://tree/primary%3ADocs%2Fone';
const TWO = 'content://tree/primary%3ADocs%2Ftwo';

describe('bridge — vaults on Android', () => {
  it('remembers opened vaults, newest first, with readable names', async () => {
    await invoke('vault:open', ONE);
    await invoke('vault:open', TWO);
    expect(await invoke('vault:getRecent')).toMatchObject([
      { path: TWO, name: 'two' },
      { path: ONE, name: 'one' },
    ]);
  });

  it('knows the vault that an older version has saved natively', async () => {
    native.saved = ONE;
    expect(await invoke('vault:getRecent')).toMatchObject([{ path: ONE }]);
    expect(await invoke('vault:inspect', ONE)).toBeNull();
  });

  it('inspects only folders that have not been opened before', async () => {
    expect(await invoke('vault:inspect', ONE)).toMatchObject({ noteCount: 3 });
    await invoke('vault:open', ONE);
    await invoke('vault:open', TWO);
    expect(await invoke('vault:inspect', ONE)).toBeNull();
  });

  it('stops watching the old vault before the root changes', async () => {
    await invoke('vault:open', ONE);
    await invoke('vault:open', TWO);
    expect(watchers).toEqual([{ root: ONE, closedAt: ONE }, { root: TWO }]);
  });

  it('keeps the open vault when another one cannot be read', async () => {
    await invoke('vault:open', ONE);
    await expect(invoke('vault:open', 'content://gone')).rejects.toThrow('Permission revoked');
    await invoke('file:write', 'Note.md', 'edited');
    expect(await folders.get(ONE)!.readFile('Note.md')).toContain('edited');
    expect(watchers).toHaveLength(2); // watching again
    expect(await invoke('vault:getRecent')).toMatchObject([{ path: ONE }]);
    expect(native.saved).toBe(ONE);
  });

  it('keeps sync settings per vault; former shared ones belong to the vault used last', async () => {
    const server = { syncMode: 'server', serverUrl: 'https://n.example', syncToken: '' };
    storage.set('notes-app:syncConfig', JSON.stringify(server));
    native.saved = ONE;
    await invoke('vault:open', TWO);
    expect(await invoke('sync:getConfig')).toEqual({ syncMode: 'syncthing' });
    await invoke('sync:setConfig', { syncMode: 'none' });
    await invoke('vault:open', ONE);
    expect(await invoke('sync:getConfig')).toEqual(server);
    await invoke('vault:open', TWO);
    expect(await invoke('sync:getConfig')).toEqual({ syncMode: 'none' });
  });

  it('creates folders and moves notes', async () => {
    await invoke('vault:open', ONE);
    expect(await invoke('folder:create', '', 'work')).toBe('work');
    expect(await invoke('folder:list')).toEqual(['work']);
    expect(await invoke('file:create', 'New', 'work')).toMatchObject({ path: 'work/New.md' });
    await invoke('file:move', 'Note.md', 'work');
    expect(await folders.get(ONE)!.readFile('work/Note.md')).toBe('in one');
  });
});
