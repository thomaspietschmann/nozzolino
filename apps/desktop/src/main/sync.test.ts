import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { IPC, sha256Hex16 } from '@notes-app/common';
import type { SyncReport } from '@notes-app/common';
import { NodeVaultFS } from '@notes-app/vault';

let userData = '';
const handlers = new Map<string, unknown>();
let online = true;
const showMessageBox = vi.fn(async () => ({ response: 0 }));

vi.mock('electron', () => ({
  app: { getPath: () => userData },
  net: { isOnline: () => online },
  dialog: { showMessageBox: (...args: unknown[]) => showMessageBox(...(args as [])) },
  ipcMain: {
    handle: (channel: string, handler: unknown) => {
      // Same behaviour as Electron.
      if (handlers.has(channel)) throw new Error(`second handler for '${channel}'`);
      handlers.set(channel, handler);
    },
  },
}));

const { FileEtagCache } = await import('./etagCacheStore.js');
const { getMainWindow, sendToRenderer, setMainWindow } = await import('./mainWindow.js');
const settings = await import('./store.js');
const vault = await import('./vaultManager.js');
const { forceSync } = await import('./syncManager.js');

type FakeWindow = Parameters<typeof setMainWindow>[0];

/** Minimal in-memory implementation of the sync API. */
class StubServer {
  readonly files = new Map<string, string>();
  private readonly http: Server = createServer((req, res) => {
    void this.handle(req.method ?? '', decodeURIComponent(req.url ?? ''), req, res);
  });
  url = '';

  async start(): Promise<void> {
    await new Promise<void>((resolve) => this.http.listen(0, '127.0.0.1', resolve));
    this.url = `http://127.0.0.1:${(this.http.address() as AddressInfo).port}`;
  }
  async stop(): Promise<void> {
    this.http.closeAllConnections();
    await new Promise((resolve) => this.http.close(resolve));
  }
  private async handle(
    method: string,
    url: string,
    req: AsyncIterable<Buffer>,
    res: import('node:http').ServerResponse,
  ): Promise<void> {
    if (url === '/api/files') {
      const list = [];
      for (const [path, c] of this.files) list.push({ path, etag: await sha256Hex16(c), mtime: 0 });
      res.end(JSON.stringify(list));
      return;
    }
    const path = url.slice('/api/files/'.length);
    if (method === 'PUT') {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk);
      this.files.set(path, Buffer.concat(chunks).toString('utf8'));
      res.end(JSON.stringify({ path, etag: await sha256Hex16(this.files.get(path)!) }));
    } else if (method === 'DELETE') {
      this.files.delete(path);
      res.end('{}');
    } else {
      const content = this.files.get(path)!;
      res.setHeader('ETag', await sha256Hex16(content));
      res.end(content);
    }
  }
}

describe('desktop sync', () => {
  let base: string;
  let vaultDir: string;
  let server: StubServer;
  let sent: { channel: string; payload: unknown }[];

  const newWindow = (): FakeWindow & { destroyed: boolean } => {
    const win = {
      destroyed: false,
      isDestroyed: () => win.destroyed,
      webContents: {
        send: (channel: string, payload: unknown) => {
          if (win.destroyed) throw new Error('Object has been destroyed');
          sent.push({ channel, payload });
        },
      },
    };
    return win as unknown as FakeWindow & { destroyed: boolean };
  };
  const useServer = (url: string) =>
    settings.setSyncConfig(vaultDir, { syncMode: 'server', serverUrl: url, syncToken: 't' });

  beforeEach(async () => {
    base = await mkdtemp(join(tmpdir(), 'desktop-sync-'));
    userData = join(base, 'userData');
    vaultDir = join(base, 'vault');
    await mkdir(vaultDir);
    server = new StubServer();
    await server.start();
    sent = [];
    showMessageBox.mockClear();
    setMainWindow(newWindow());
  });
  afterEach(async () => {
    await vault.closeVault();
    await server.stop();
    await rm(base, { recursive: true, force: true });
  });

  it('keeps etags apart per vault and per server, across instances', async () => {
    const cache = new FileEtagCache('/v1', 'https://a.example');
    await cache.load();
    cache.set('a.md', 'etag');
    await cache.persist();
    const load = async (v: string, url: string): Promise<string[]> => {
      const c = new FileEtagCache(v, url);
      await c.load();
      return c.keys();
    };
    expect(await load('/v1', 'https://a.example/')).toEqual(['a.md']);
    expect(await load('/v1', 'https://b.example')).toEqual([]);
    expect(await load('/v2', 'https://a.example')).toEqual([]);
    expect(await readdir(userData)).toEqual(['sync-etag-cache.json']);
  });

  it('drops entries that older versions stored per vault only', async () => {
    await mkdir(userData);
    const file = join(userData, 'sync-etag-cache.json');
    await writeFile(file, JSON.stringify({ '/v1': { 'a.md': 'x' } }));
    const cache = new FileEtagCache('/v1', 'https://a.example');
    await cache.load();
    expect(cache.keys()).toEqual([]);
    await cache.persist();
    expect(Object.keys(JSON.parse(await readFile(file, 'utf8')) as object)).toEqual([
      '/v1|https://a.example',
    ]);
  });

  it('keeps all notes and uploads them when switched to a fresh server', async () => {
    await writeFile(join(vaultDir, 'a.md'), 'a');
    await writeFile(join(vaultDir, 'b.md'), 'b');
    await useServer(server.url);
    await vault.openVault(vaultDir);
    await forceSync();
    expect([...server.files.keys()]).toEqual(['a.md', 'b.md']);

    const fresh = new StubServer();
    await fresh.start();
    vault.applySyncConfig({ syncMode: 'server', serverUrl: fresh.url, syncToken: 't' });
    await forceSync();
    expect((await readdir(vaultDir)).sort()).toEqual(['a.md', 'b.md']);
    expect([...fresh.files.keys()]).toEqual(['a.md', 'b.md']);
    await fresh.stop();
  });

  it('asks before a mass deletion and restores the files on request', async () => {
    await writeFile(join(vaultDir, 'a.md'), 'a');
    await useServer(server.url);
    await vault.openVault(vaultDir);
    await forceSync();
    server.files.clear();

    showMessageBox.mockResolvedValueOnce({ response: 1 });
    await forceSync();
    expect(showMessageBox).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => expect([...server.files.keys()]).toEqual(['a.md']));
    expect(await readdir(vaultDir)).toEqual(['a.md']);
  });

  it('shows one dialog at a time', async () => {
    await writeFile(join(vaultDir, 'a.md'), 'a');
    await useServer(server.url);
    await vault.openVault(vaultDir);
    await forceSync();
    server.files.clear();

    let answer = (_: { response: number }): void => {};
    showMessageBox.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    await forceSync();
    await forceSync();
    expect(showMessageBox).toHaveBeenCalledTimes(1);
    answer({ response: 0 });
    await new Promise((resolve) => setTimeout(resolve, 0));
    await forceSync();
    expect(showMessageBox).toHaveBeenCalledTimes(2);
  });

  const statuses = () =>
    sent.filter((e) => e.channel === IPC.SYNC_STATUS_CHANGED).map((e) => e.payload as SyncReport);
  const lastStatus = () => statuses().at(-1);

  it('uploads a save and an edit by another program without waiting for the next poll', async () => {
    await writeFile(join(vaultDir, 'a.md'), 'a');
    await useServer(server.url);
    await vault.openVault(vaultDir);
    await vi.waitFor(() => expect(lastStatus()?.status).toBe('synced'));

    await vault.writeFile('a.md', 'typed', 'a');
    expect(lastStatus()?.status).toBe('syncing');
    await vi.waitFor(() => expect(server.files.get('a.md')).toContain('typed'), 5000);
    await vi.waitFor(() => expect(lastStatus()?.status).toBe('synced'));

    await vault.moveFile('a.md', 'work');
    await vi.waitFor(() => expect([...server.files.keys()]).toEqual(['work/a.md']), 5000);

    await writeFile(join(vaultDir, 'vim.md'), 'from vim');
    await vi.waitFor(() => expect(server.files.get('vim.md')).toBe('from vim'), 8000);
  }, 15_000);

  it('tells an unreachable server from a missing network, and names a missing token', async () => {
    await settings.setSyncConfig(vaultDir, {
      syncMode: 'server', serverUrl: 'http://127.0.0.1:1', syncToken: 't',
    });
    await vault.openVault(vaultDir);
    await forceSync();
    expect(lastStatus()).toMatchObject({
      status: 'error', detail: expect.stringContaining('cannot be reached') as string,
    });
    online = false;
    await forceSync();
    online = true;
    expect(lastStatus()?.status).toBe('offline');

    vault.applySyncConfig({ syncMode: 'server', serverUrl: server.url, syncToken: '' });
    expect(lastStatus()).toMatchObject({
      status: 'error', detail: expect.stringContaining('token is missing') as string,
    });
  });

  it('reports pulled notes as foreign edits and leaves no temp files', async () => {
    server.files.set('note.md', 'remote');
    server.files.set('pic.png', 'binary');
    await useServer(server.url);
    await vault.openVault(vaultDir);
    await forceSync();
    expect((await readdir(vaultDir)).sort()).toEqual(['note.md', 'pic.png']);
    const changes = sent.filter((e) => e.channel === IPC.VAULT_FILE_CHANGED);
    expect(changes[0]?.payload).toMatchObject({ relativePath: 'note.md', selfWrite: false });
    // Attachments must not show up as notes.
    expect(vault.getIndex()?.getAllNotes().map((n) => n.path)).toEqual(['note.md']);
  });

  it('keeps the local version of a conflicting note as a conflict copy', async () => {
    await writeFile(join(vaultDir, 'a.md'), 'mine');
    server.files.set('a.md', 'theirs');
    await useServer(server.url);
    await vault.openVault(vaultDir);
    await forceSync();
    expect(await readFile(join(vaultDir, 'a.md'), 'utf8')).toBe('theirs');
    const copy = (await readdir(vaultDir)).find((n) => n.includes('.sync-conflict-'));
    expect(await readFile(join(vaultDir, copy!), 'utf8')).toBe('mine');
    expect([...server.files.keys()]).toEqual(['a.md']);
  });

  it('keeps a pulled version that a late save has not seen as a conflict copy', async () => {
    await writeFile(join(vaultDir, 'a.md'), 'base');
    await useServer(server.url);
    await vault.openVault(vaultDir);
    await forceSync();
    server.files.set('a.md', 'pulled');
    await forceSync();

    const conflict = await vault.writeFile('a.md', 'typed', 'base');
    expect(await readFile(join(vaultDir, conflict!.conflictFilePath), 'utf8')).toBe('pulled');
    expect(await readFile(join(vaultDir, 'a.md'), 'utf8')).toContain('typed');
  });

  it('does not report a note as deleted that a save has restored meanwhile', async () => {
    await writeFile(join(vaultDir, 'a.md'), 'a');
    await writeFile(join(vaultDir, 'b.md'), 'b');
    await useServer(server.url);
    await vault.openVault(vaultDir);
    await forceSync();
    server.files.delete('a.md');
    // The editor saves right after the engine has deleted the file.
    const removed = vi.spyOn(NodeVaultFS.prototype, 'deleteFile').mockImplementationOnce(
      async function (this: InstanceType<typeof NodeVaultFS>, path: string) {
        await rm(join(vaultDir, path));
        void vault.writeFile(path, 'typed', 'a');
      },
    );
    sent = [];
    await forceSync();
    removed.mockRestore();
    await vi.waitFor(async () =>
      expect(await readFile(join(vaultDir, 'a.md'), 'utf8')).toContain('typed'),
    );
    expect(sent.filter((e) => (e.payload as { event?: string }).event === 'unlink')).toEqual([]);
    expect(vault.getIndex()?.getNoteByPath('a.md')).toBeDefined();
  });

  it('survives closing the window and uses the next one', async () => {
    const first = newWindow();
    setMainWindow(first);
    first.destroyed = true;
    expect(getMainWindow()).toBeNull();
    expect(() => sendToRenderer(IPC.SYNC_STATUS_CHANGED, 'synced')).not.toThrow();
    setMainWindow(newWindow());
    sendToRenderer(IPC.SYNC_STATUS_CHANGED, 'synced');
    expect(sent).toEqual([{ channel: IPC.SYNC_STATUS_CHANGED, payload: 'synced' }]);
  });

  it('rejects paths outside the vault in the IPC operations', async () => {
    await writeFile(join(base, 'secret.md'), 'secret');
    await vault.openVault(vaultDir);
    await expect(vault.readFile('../secret.md')).rejects.toThrow(/outside the vault/);
    await expect(vault.writeFile('../secret.md', 'x')).rejects.toThrow(/outside the vault/);
    await expect(vault.deleteFile('../secret.md')).rejects.toThrow(/outside the vault/);
    await expect(vault.saveImage('eA==', 'png', '../x.md')).rejects.toThrow(/outside the vault/);
    expect(await readFile(join(base, 'secret.md'), 'utf8')).toBe('secret');
  });
});
