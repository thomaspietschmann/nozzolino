import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { MemoryVaultFS } from '@notes-app/vault';

// Android app shell: native plugins, lifecycle events and localStorage are faked, the
// bridge and the sync engine are real.

let native: boolean;
let calls: string[];
let etagStore: Record<string, Record<string, string>>;
let appStateListener: ((state: { isActive: boolean }) => void) | undefined;
let releaseStop: (() => void) | undefined;
let releaseList: (() => void) | undefined;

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
      etagStore[scopeKey(o)] = o.etags;
    },
    requestNotificationPermission: async () => {
      calls.push('permission');
      return { granted: false };
    },
  },
  VaultPlugin: {
    setRoot: async () => void calls.push('setRoot'),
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
    }
  },
  NativeVaultPlugin: plugins.VaultPlugin,
}));

const settle = () => vi.advanceTimersByTimeAsync(0);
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

    const storage = new Map<string, string>();
    vi.stubGlobal('window', {});
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => void storage.set(key, value),
      removeItem: (key: string) => void storage.delete(key),
    });
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      calls.push(`${method} ${new URL(url).pathname}`);
      if (method === 'PUT') return Response.json({ etag: 'pushed' });
      if (releaseList) await new Promise<void>((resolve) => (releaseList = resolve));
      return Response.json([]);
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
    releaseList = () => undefined;
    await invoke('vault:open', 'content://vault');
    await settle();
    calls = [];
    const opened = invoke('vault:open', 'content://other');
    await settle();
    expect(calls).not.toContain('setRoot');
    releaseList();
    releaseList = undefined;
    await opened;
    expect(calls).toContain('setRoot');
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
    await vi.advanceTimersByTimeAsync(120_000);
    expect(serverLists()).toBe(2);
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
