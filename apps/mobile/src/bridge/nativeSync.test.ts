import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { MemoryVaultFS } from '@notes-app/vault';

// Android app shell: native plugins, lifecycle events and localStorage are faked, the
// bridge and the sync engine are real.

let native: boolean;
const vaults: MemoryVaultFS[] = [];
let calls: string[];
let etagStore: Record<string, Record<string, string>>;
let appStateListener: ((state: { isActive: boolean }) => void) | undefined;
let releaseStop: (() => void) | undefined;
let releaseList: (() => void) | undefined;
let releaseEtags: (() => void) | undefined;

const scopeKey = (o: { vaultUri: string; serverUrl: string }) => `${o.vaultUri}|${o.serverUrl}`;

const plugins: Record<string, Record<string, (o: never) => Promise<unknown>>> = {
  SyncPlugin: {
    setConfig: async (o: { mode: string; vaultUri: string }) => {
      calls.push(`setConfig ${o.mode} ${o.vaultUri}`);
    },
    start: async () => void calls.push('start'),
    stop: async () => {
      calls.push('stop');
      if (releaseStop) await new Promise<void>((resolve) => (releaseStop = resolve));
      return { idle: true };
    },
    getEtags: async (o: { vaultUri: string; serverUrl: string }) => ({
      etags: etagStore[scopeKey(o)] ?? {},
    }),
    setEtags: async (o: { vaultUri: string; serverUrl: string; etags: Record<string, string> }) => {
      if (releaseEtags) await new Promise<void>((resolve) => (releaseEtags = resolve));
      etagStore[scopeKey(o)] = o.etags;
    },
    requestNotificationPermission: async () => {
      calls.push('permission');
      return { granted: false };
    },
  },
  VaultPlugin: {
    setRoot: async () => void calls.push('setRoot'),
    addListener: async () => {},
  },
};

vi.mock('@capacitor/core', () => ({
  Capacitor: { isNativePlatform: () => native, getPlatform: () => 'android' },
  registerPlugin: (name: string) => plugins[name],
}));

vi.mock('@capacitor/app', () => ({
  App: {
    addListener: async (_event: string, listener: (state: { isActive: boolean }) => void) => {
      // The bridge registers first, the poll watcher later; only the former matters here.
      appStateListener ??= listener;
      return { remove: vi.fn() };
    },
  },
}));

vi.mock('../fs/CapacitorVaultFS.js', () => ({
  CapacitorVaultFS: class extends MemoryVaultFS {
    constructor() {
      super();
      this.seed('Note.md', '# Note\n');
      vaults.push(this);
    }
  },
  NativeVaultPlugin: plugins.VaultPlugin,
}));

const realSetTimeout = setTimeout;
/** Lets pending work finish, including Web Crypto, which resolves outside the fake clock. */
const settle = async () => {
  for (let i = 0; i < 10; i++) {
    await vi.advanceTimersByTimeAsync(0);
    await new Promise((resolve) => realSetTimeout(resolve, 1));
  }
};
const serverLists = () => calls.filter((c) => c === 'GET /api/files').length;

const SERVER_CONFIG = {
  syncMode: 'server',
  serverUrl: 'https://notes.example',
  syncToken: 'secret',
};

async function openApp(config: object = SERVER_CONFIG) {
  localStorage.setItem('notes-app:syncConfig', JSON.stringify(config));
  vi.resetModules();
  appStateListener = undefined;
  const { installBridge } = await import('./bridge.js');
  installBridge();
  const { invoke } = (window as unknown as {
    electronAPI: { invoke: (channel: string, ...args: unknown[]) => Promise<unknown> };
  }).electronAPI;
  return invoke;
}

describe('sync hand-off between the JS engine and native background sync', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    native = true;
    calls = [];
    etagStore = {};
    releaseStop = undefined;
    releaseList = undefined;
    releaseEtags = undefined;

    const storage = new Map<string, string>();
    vi.stubGlobal('window', {});
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => void storage.set(key, value),
      removeItem: (key: string) => void storage.delete(key),
    });
    const serverFiles = new Set<string>();
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      calls.push(`${method} ${new URL(url).pathname}`);
      if (method === 'PUT') {
        serverFiles.add(decodeURIComponent(new URL(url).pathname.slice('/api/files/'.length)));
        return Response.json({ etag: 'pushed' });
      }
      if (releaseList) await new Promise<void>((resolve) => (releaseList = resolve));
      return Response.json([...serverFiles].map((path) => ({ path, etag: 'pushed' })));
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('waits for native to stop before opening the vault', async () => {
    const invoke = await openApp();
    releaseStop = () => undefined;
    const opened = invoke('vault:open', 'content://vault');
    await settle();
    expect(calls).toEqual(['stop']);
    releaseStop();
    await opened;
    expect(calls[1]).toBe('setRoot');
  });

  it('finishes the running JS pass before switching to another vault', async () => {
    const invoke = await openApp();
    // Requests are cancelled by the switch, but local work of the pass has to finish.
    releaseEtags = () => undefined;
    await invoke('vault:open', 'content://vault');
    await settle();
    calls = [];
    const opened = invoke('vault:open', 'content://other');
    await settle();
    expect(calls).not.toContain('setRoot');
    releaseEtags();
    releaseEtags = undefined;
    await opened;
    expect(calls).toContain('setRoot');
  });

  it('opens a vault and hands over to native although the server never answers', async () => {
    const invoke = await openApp();
    localStorage.setItem('notes-app:syncConfig:content://other', JSON.stringify(SERVER_CONFIG));
    releaseList = () => undefined; // the listing hangs from here on
    await invoke('vault:open', 'content://vault');
    await settle();
    calls = [];
    const opened = invoke('vault:open', 'content://other');
    await settle();
    expect(calls).toContain('setRoot'); // the old pass was cancelled
    await opened;
    await settle();
    appStateListener!({ isActive: false });
    await settle();
    expect(calls).not.toContain('start');
    await vi.advanceTimersByTimeAsync(80_000);
    await settle();
    expect(calls).toContain('start');
  });

  it('stops a leftover native pass even if server sync is off', async () => {
    const invoke = await openApp({ syncMode: 'none' });
    await invoke('vault:open', 'content://vault');
    expect(calls).toContain('stop');
  });

  it('shares etags with native, scoped to vault and server', async () => {
    const invoke = await openApp();
    await invoke('vault:open', 'content://vault');
    await settle();
    expect(etagStore).toEqual({
      'content://vault|https://notes.example': { 'Note.md': 'pushed' },
    });
  });

  it('pauses the JS engine in the background and syncs at once on return', async () => {
    const invoke = await openApp();
    await invoke('vault:open', 'content://vault');
    await settle();
    calls = [];

    appStateListener!({ isActive: false });
    await settle();
    expect(calls).toEqual(['start']);
    await vi.advanceTimersByTimeAsync(600_000);
    expect(serverLists()).toBe(0);

    releaseStop = () => undefined;
    appStateListener!({ isActive: true });
    await settle();
    expect(calls).toEqual(['start', 'stop']);
    releaseStop();
    await settle();
    expect(serverLists()).toBe(1);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(serverLists()).toBe(2);
  });

  it('syncs soon after a save, but leaves a save on the way out to native', async () => {
    const invoke = await openApp();
    await invoke('vault:open', 'content://vault');
    await settle();
    calls = [];
    await invoke('file:write', 'Note.md', 'typed');
    await vi.advanceTimersByTimeAsync(1_000);
    expect(calls).toEqual([]);
    await vi.advanceTimersByTimeAsync(1_000);
    await settle();
    expect(calls).toEqual(['GET /api/files', 'PUT /api/files/Note.md']);

    calls = [];
    await invoke('file:move', 'Note.md', 'work');
    await vi.advanceTimersByTimeAsync(2_000);
    await settle();
    expect(calls).toContain('PUT /api/files/work/Note.md');
    await invoke('file:move', 'work/Note.md', '');
    await vi.advanceTimersByTimeAsync(2_000);
    await settle();

    calls = [];
    await invoke('file:write', 'Note.md', 'typed more');
    appStateListener!({ isActive: false });
    await settle();
    await invoke('file:write', 'Note.md', 'saved while hidden');
    await vi.advanceTimersByTimeAsync(10_000);
    await settle();
    expect(calls).toEqual(['start']);
  });

  it('looks for files that Syncthing has delivered on a forced sync', async () => {
    const invoke = await openApp({ syncMode: 'syncthing' });
    await invoke('vault:open', 'content://vault');
    await settle();
    const { on } = (window as unknown as {
      electronAPI: { on: (channel: string, handler: (e: unknown) => void) => () => void };
    }).electronAPI;
    const changed = vi.fn();
    on('vault:fileChanged', changed);
    vaults.at(-1)!.seed('Delivered.md', 'text');
    await invoke('sync:forceSync');
    expect(changed).toHaveBeenCalledWith(
      expect.objectContaining({ event: 'add', relativePath: 'Delivered.md' }),
    );
  });

  it('exports through the native document picker', async () => {
    const invoke = await openApp();
    await invoke('vault:open', 'content://vault');
    plugins.VaultPlugin!.exportZip = async (o: { name: string }) => ({ name: `My ${o.name}` });
    expect(await invoke('export:zip')).toBe('My vault.zip');
    plugins.VaultPlugin!.exportZip = async () => ({ name: null }); // cancelled
    expect(await invoke('export:zip')).toBeNull();
    plugins.VaultPlugin!.exportZip = async () => Promise.reject(new Error('disk full'));
    await expect(invoke('export:zip')).rejects.toThrow('disk full');
  });

  it('waits for the editor to be saved before native starts', async () => {
    const invoke = await openApp();
    await invoke('vault:open', 'content://vault');
    await settle();
    const { on } = (window as unknown as {
      electronAPI: { on: (channel: string, handler: () => void) => () => void };
    }).electronAPI;
    const flushRequested = vi.fn();
    on('app:flushRequest', flushRequested);
    appStateListener!({ isActive: false });
    await settle();
    expect(flushRequested).toHaveBeenCalled();
    expect(calls).not.toContain('start');
    await invoke('app:flushDone', true);
    await settle();
    expect(calls).toContain('start');
  });

  it('starts native only after the running JS pass has finished', async () => {
    const invoke = await openApp();
    releaseList = () => undefined;
    await invoke('vault:open', 'content://vault');
    await settle();
    appStateListener!({ isActive: false });
    await settle();
    expect(calls).not.toContain('start');
    releaseList();
    await settle();
    expect(calls.at(-1)).toBe('start');
  });

  it('does not start native if the user is back before the JS pass finished', async () => {
    const invoke = await openApp();
    releaseList = () => undefined;
    await invoke('vault:open', 'content://vault');
    await settle();
    appStateListener!({ isActive: false });
    appStateListener!({ isActive: true });
    releaseList();
    releaseList = undefined;
    await settle();
    expect(calls).not.toContain('start');
  });

  it('does not start native without a server config', async () => {
    const invoke = await openApp({ syncMode: 'syncthing' });
    await invoke('vault:open', 'content://vault');
    appStateListener!({ isActive: false });
    await settle();
    expect(calls).not.toContain('start');
  });

  it.each([
    ['http://notes.example', 'none'],
    ['http://10.0.0.2:8080', 'server'],
  ])('passes %s on to native as "%s"', async (serverUrl, mode) => {
    const invoke = await openApp({ ...SERVER_CONFIG, serverUrl });
    await invoke('vault:open', 'content://vault');
    await invoke('sync:setConfig', { ...SERVER_CONFIG, serverUrl });
    await settle();
    const forwarded = calls.filter((c) => c.startsWith('setConfig'));
    expect(forwarded).toEqual(Array(2).fill(`setConfig ${mode} content://vault`));
    appStateListener!({ isActive: false });
    await settle();
    expect(calls.includes('start')).toBe(mode === 'server');
  });

  it('asks for the notification permission once, in the foreground', async () => {
    let invoke = await openApp({ syncMode: 'none' });
    await invoke('vault:open', 'content://vault');
    await settle();
    expect(calls).not.toContain('permission');
    await invoke('sync:setConfig', SERVER_CONFIG);
    await settle();
    appStateListener!({ isActive: false });
    await settle();

    invoke = await openApp();
    await invoke('vault:open', 'content://vault');
    await settle();
    expect(calls.filter((c) => c === 'permission')).toHaveLength(1);
    expect(calls.indexOf('permission')).toBeLessThan(calls.indexOf('start'));
  });
});
