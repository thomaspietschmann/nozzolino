import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { MemoryVaultFS } from '@notes-app/vault';
import { sha256Hex16 } from '@notes-app/common';
import { serverProof } from '@notes-app/sync';
import type { SyncReport } from '@notes-app/common';

const platform = { native: false };

vi.mock('@capacitor/core', () => ({
  Capacitor: {
    isNativePlatform: () => platform.native,
    getPlatform: () => (platform.native ? 'android' : 'web'),
  },
  registerPlugin: () => ({}),
}));
vi.mock('@capacitor/app', () => ({
  App: { addListener: vi.fn().mockResolvedValue({ remove: vi.fn() }) },
}));

/** Vault contents per database name, so tests can prepare and inspect them. */
const vaults = new Map<string, MemoryVaultFS>();
vi.mock('../fs/WebVaultFS.js', () => ({
  WebVaultFS: class {
    constructor(name: string) {
      const fs = vaults.get(name) ?? new MemoryVaultFS();
      vaults.set(name, fs);
      return Object.assign(fs, { open: async () => {}, isEmpty: async () => false });
    }
  },
}));
vi.mock('../fs/CapacitorVaultFS.js', () => ({
  CapacitorVaultFS: class {},
  NativeVaultPlugin: {},
}));
vi.mock('../fs/CapacitorWatcher.js', () => ({
  watchVaultByPoll: vi.fn(() => ({ close: vi.fn() })),
}));

const { installBridge } = await import('./bridge.js');

const storage = new Map<string, string>();
vi.stubGlobal('localStorage', {
  getItem: (k: string) => storage.get(k) ?? null,
  setItem: (k: string, v: string) => void storage.set(k, v),
  removeItem: (k: string) => void storage.delete(k),
});
vi.stubGlobal('window', {});
vi.stubGlobal('navigator', { onLine: true });

const TOKEN = 't';
/** Files per server URL. */
const servers = new Map<string, Map<string, string>>();
vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
  if (input.includes('/api/health')) {
    const challenge = new URL(input).searchParams.get('challenge');
    const proof = challenge ? await serverProof(TOKEN, challenge) : undefined;
    return Response.json({ ok: true, version: '1', proof });
  }
  const { Authorization } = init!.headers as Record<string, string>;
  if (Authorization !== `Bearer ${TOKEN}`) return new Response('', { status: 401 });
  const [base = '', path = ''] = input.split('/api/files');
  if (path === '/.connection-test') return new Response('', { status: 404 });
  const files = servers.get(base)!;
  const name = decodeURIComponent(path.slice(1));
  if (!name) {
    const list = [...files].map(async ([p, c]) => ({ path: p, etag: await sha256Hex16(c) }));
    return Response.json(await Promise.all(list));
  }
  if (init?.method === 'PUT') {
    files.set(name, init.body as string);
    return Response.json({ etag: await sha256Hex16(init.body as string) });
  }
  if (init?.method === 'DELETE') {
    files.delete(name);
    return Response.json({});
  }
  const content = files.get(name)!;
  return new Response(content, { headers: { ETag: await sha256Hex16(content) } });
});

interface Api {
  invoke<T>(channel: string, ...args: unknown[]): Promise<T>;
  on(channel: string, handler: (payload: unknown) => void): () => void;
}
const api = (): Api => (window as unknown as { electronAPI: Api }).electronAPI;

const useServer = (serverUrl: string) =>
  api().invoke('sync:setConfig', { syncMode: 'server', serverUrl, syncToken: TOKEN });
const forceSync = () => api().invoke('sync:forceSync');

describe('bridge — server sync', () => {
  beforeEach(async () => {
    platform.native = false;
    storage.clear();
    vaults.clear();
    servers.clear();
    servers.set('https://one', new Map());
    servers.set('https://two', new Map());
    installBridge();
    vaults.set('v1', new MemoryVaultFS());
    vaults.get('v1')!.seed('a.md', 'a');
    vaults.get('v1')!.seed('sub/b.md', 'b');
    await api().invoke('vault:open', 'v1');
    await useServer('https://one');
    await forceSync();
  });
  afterEach(async () => {
    platform.native = false;
    await api().invoke('sync:setConfig', { syncMode: 'none' });
  });

  it('does not delete server files when another, empty vault is opened', async () => {
    expect([...servers.get('https://one')!.keys()]).toEqual(['a.md', 'sub/b.md']);
    await api().invoke('vault:open', 'v2');
    await useServer('https://one');
    await forceSync();
    expect([...servers.get('https://one')!.keys()]).toEqual(['a.md', 'sub/b.md']);
    expect([...vaults.get('v2')!.getTextFiles().keys()]).toEqual(['a.md', 'sub/b.md']);
  });

  it('does not delete local files when the server changes', async () => {
    await useServer('https://two');
    await forceSync();
    expect([...vaults.get('v1')!.getTextFiles().keys()]).toEqual(['a.md', 'sub/b.md']);
    expect([...servers.get('https://two')!.keys()]).toEqual(['a.md', 'sub/b.md']);
  });

  const lastReport = () => {
    const reports: SyncReport[] = [];
    api().on('sync:statusChanged', (r) => reports.push(r as SyncReport));
    return () => reports.at(-1);
  };

  it('holds back a mass deletion and restores the files when asked to', async () => {
    const last = lastReport();
    servers.get('https://one')!.clear();
    await forceSync();
    const held = { local: ['a.md', 'sub/b.md'], remote: [] };
    expect(last()).toMatchObject({ status: 'error', heldDeletes: held });
    expect(servers.get('https://one')!.size).toBe(0);
    expect(vaults.get('v1')!.getTextFiles().size).toBe(2);

    await api().invoke('sync:resolveHeldDeletes', 'restore', held);
    expect(servers.get('https://one')!.size).toBe(2);
    expect(vaults.get('v1')!.getTextFiles().size).toBe(2);
    expect(last()).toEqual({ status: 'synced' });
  });

  it('carries out a held mass deletion once it is confirmed, but only for the files shown', async () => {
    const last = lastReport();
    servers.get('https://one')!.clear();
    await forceSync();
    await api().invoke('sync:resolveHeldDeletes', 'delete', { local: ['a.md'], remote: [] });
    expect(vaults.get('v1')!.getTextFiles().size).toBe(2);
    await api().invoke('sync:resolveHeldDeletes', 'delete', last()!.heldDeletes);
    expect(vaults.get('v1')!.getTextFiles().size).toBe(0);
    expect(last()?.status).toBe('synced');
  });

  it('explains an incomplete configuration', async () => {
    const last = lastReport();
    await api().invoke('sync:setConfig', { syncMode: 'server', serverUrl: 'https://one' });
    expect(last()).toMatchObject({ status: 'error' });
    expect(last()!.detail).toContain('token is missing');
  });

  it('reports pulled notes as foreign edits', async () => {
    const events: unknown[] = [];
    api().on('vault:fileChanged', (e) => events.push(e));
    servers.get('https://one')!.set('a.md', 'edited elsewhere');
    await forceSync();
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ relativePath: 'a.md', selfWrite: false });
    expect(await vaults.get('v1')!.readFile('a.md')).toBe('edited elsewhere');
  });

  it('keeps a pulled version that a late save has not seen as a conflict copy', async () => {
    servers.get('https://one')!.set('a.md', 'pulled');
    await forceSync();
    const conflict = await api().invoke<{ conflictFilePath: string }>(
      'file:write',
      'a.md',
      'typed',
      'a',
    );
    const fs = vaults.get('v1')!;
    expect(await fs.readFile(conflict.conflictFilePath)).toBe('pulled');
    expect(await fs.readFile('a.md')).toContain('typed');
  });

  const test = (url: string, token: string) =>
    api().invoke<{ ok: boolean; version?: string; error?: string }>('sync:testConnection', url, token);

  it('explains on Android that http:// is only for private addresses', async () => {
    platform.native = true;
    const refused = await test('http://notes.example', TOKEN);
    expect(refused.ok).toBe(false);
    expect(refused.error).toContain('https://');
    expect(await test('http://10.0.0.2:8080', TOKEN)).toEqual({ ok: true, version: '1' });
    expect(await test('http://10.0.0.2:8080', 'wrong')).toMatchObject({
      ok: false,
      error: expect.stringContaining('token'),
    });
  });

  it('tests the token, too', async () => {
    expect(await test('https://one', TOKEN)).toEqual({ ok: true, version: '1' });
    expect(await test('https://one', 'wrong')).toMatchObject({
      ok: false,
      error: expect.stringContaining('rejected the token'),
    });
  });
});
