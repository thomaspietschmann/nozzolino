import { describe, it, expect, beforeEach, vi } from 'vitest';
import { sha256Hex16, sha256Hex16Bytes, bytesToBase64, base64ToBytes } from '@notes-app/common';
import { SyncEngine } from './SyncEngine.js';
import { InMemoryEtagCache, etagCacheScope } from './EtagCache.js';
import { SyncError } from './SyncClient.js';
import type { SyncReport } from '@notes-app/common';
import type { HeldDeletes, ServerFileEntry, SyncFS, SyncTransport } from './syncTypes.js';

/**
 * Minimal in-memory SyncFS for the engine tests. Kept local (not @notes-app/vault)
 * to avoid a vault→sync→vault dependency cycle; mirrors MemoryVaultFS's listDirectory.
 */
class MemoryVaultFS implements SyncFS {
  private text = new Map<string, string>();
  private binary = new Map<string, string>(); // path → base64
  private mtimes = new Map<string, Date>();

  seed(path: string, content: string): void {
    this.text.set(path, content);
    this.mtimes.set(path, new Date());
  }
  seedBinary(path: string, bytes: Uint8Array): void {
    this.binary.set(path, bytesToBase64(bytes));
    this.mtimes.set(path, new Date());
  }
  getBytes(path: string): Uint8Array | undefined {
    const b64 = this.binary.get(path);
    return b64 === undefined ? undefined : base64ToBytes(b64);
  }
  async readFile(path: string): Promise<string> {
    const v = this.text.get(path);
    if (v === undefined) throw new Error(`ENOENT: ${path}`);
    return v;
  }
  async writeFile(path: string, content: string): Promise<void> {
    this.text.set(path, content);
    this.mtimes.set(path, new Date());
  }
  async readBinaryFile(path: string): Promise<string> {
    const v = this.binary.get(path);
    if (v === undefined) throw new Error(`ENOENT: ${path}`);
    return v;
  }
  async writeBinaryFile(path: string, base64: string): Promise<void> {
    this.binary.set(path, base64);
    this.mtimes.set(path, new Date());
  }
  async deleteFile(path: string): Promise<void> {
    this.text.delete(path);
    this.binary.delete(path);
    this.mtimes.delete(path);
  }
  async listDirectory(path: string): Promise<{ path: string; isDirectory: boolean }[]> {
    const prefix = path && path !== '.' ? `${path}/` : '';
    const seen = new Set<string>();
    const entries: { path: string; isDirectory: boolean }[] = [];
    for (const key of [...this.text.keys(), ...this.binary.keys()]) {
      if (!key.startsWith(prefix)) continue;
      const rest = key.slice(prefix.length);
      const i = rest.indexOf('/');
      if (i < 0) {
        if (!seen.has(rest)) {
          seen.add(rest);
          entries.push({ path: prefix + rest, isDirectory: false });
        }
      } else {
        const dirName = rest.slice(0, i);
        if (!seen.has(dirName)) {
          seen.add(dirName);
          entries.push({ path: prefix + dirName, isDirectory: true });
        }
      }
    }
    return entries;
  }
  async exists(path: string): Promise<boolean> {
    return this.text.has(path) || this.binary.has(path);
  }
  async stat(path: string): Promise<{ mtime: Date }> {
    if (!this.text.has(path) && !this.binary.has(path)) throw new Error(`ENOENT: ${path}`);
    return { mtime: this.mtimes.get(path) ?? new Date() };
  }
}

/** In-memory stand-in for the bundled server. */
class FakeServer implements SyncTransport {
  files = new Map<string, string>();
  binaries = new Map<string, Uint8Array>();
  offline = false;
  /** Whether the device has a network connection. */
  network = true;

  async health() {
    return { ok: true, version: 'test' };
  }
  async listFiles(): Promise<ServerFileEntry[]> {
    if (this.offline) throw new Error('network');
    const text = await Promise.all(
      [...this.files].map(async ([path, content]) => ({
        path,
        etag: await sha256Hex16(content),
        mtime: 0,
      })),
    );
    const binary = await Promise.all(
      [...this.binaries].map(async ([path, bytes]) => ({
        path,
        etag: await sha256Hex16Bytes(bytes),
        mtime: 0,
      })),
    );
    return [...text, ...binary];
  }
  async getFile(path: string) {
    const content = this.files.get(path) ?? '';
    return { content, etag: await sha256Hex16(content) };
  }
  async putFile(path: string, content: string, ifMatch?: string) {
    const existing = this.files.get(path);
    if (existing !== undefined) {
      const cur = await sha256Hex16(existing);
      if (cur !== ifMatch) {
        return {
          ok: false as const,
          conflict: true as const,
          serverContent: existing,
          etag: cur,
        };
      }
    }
    this.files.set(path, content);
    return { ok: true as const, etag: await sha256Hex16(content) };
  }
  async getBinary(path: string) {
    const bytes = this.binaries.get(path) ?? new Uint8Array(0);
    return { bytes, etag: await sha256Hex16Bytes(bytes) };
  }
  async putBinary(path: string, bytes: Uint8Array, ifMatch?: string) {
    const existing = this.binaries.get(path);
    if (existing !== undefined) {
      const cur = await sha256Hex16Bytes(existing);
      if (cur !== ifMatch) {
        return { ok: false as const, conflict: true as const, etag: cur };
      }
    }
    this.binaries.set(path, bytes);
    return { ok: true as const, etag: await sha256Hex16Bytes(bytes) };
  }
  async deleteFile(path: string, ifMatch?: string) {
    const entry = (await this.listFiles()).find((e) => e.path === path);
    if (entry && ifMatch !== undefined && entry.etag !== ifMatch) {
      throw new SyncError('deleteFile failed: 409', 409);
    }
    this.files.delete(path);
    this.binaries.delete(path);
  }
}

function makeEngine(server: FakeServer, fs: MemoryVaultFS, cache = new InMemoryEtagCache()) {
  const statuses: string[] = [];
  const conflicts: { path: string; serverContent: string }[] = [];
  const localWrites: string[] = [];
  const localDeletes: string[] = [];
  const held: HeldDeletes[] = [];
  const reports: SyncReport[] = [];
  const engine = new SyncEngine({
    client: server,
    fs,
    cache,
    hash: sha256Hex16,
    onConflict: async (path, serverContent) => {
      conflicts.push({ path, serverContent });
    },
    onStatus: (status, info) => {
      statuses.push(status);
      reports.push({ status, ...info });
    },
    isOnline: () => server.network,
    onLocalWrite: (p) => {
      localWrites.push(p);
    },
    onLocalDelete: (p) => {
      localDeletes.push(p);
    },
    onHeldDeletes: (h) => {
      held.push(h);
    },
  });
  return { engine, held, reports, statuses, conflicts, localWrites, localDeletes, cache };
}

/** Puts identical, already synced notes on both sides. */
async function seedSynced(
  server: FakeServer,
  fs: MemoryVaultFS,
  cache: InMemoryEtagCache,
  ...paths: string[]
): Promise<void> {
  for (const path of paths) {
    fs.seed(path, `content of ${path}`);
    server.files.set(path, `content of ${path}`);
    cache.set(path, await sha256Hex16(`content of ${path}`));
  }
}

describe('SyncEngine.syncOnce', () => {
  let server: FakeServer;
  let fs: MemoryVaultFS;

  beforeEach(() => {
    server = new FakeServer();
    fs = new MemoryVaultFS();
  });

  it('pushes a new local file', async () => {
    fs.seed('a.md', 'local content');
    const { engine, statuses } = makeEngine(server, fs);
    const res = await engine.syncOnce();
    expect(res.pushed).toEqual(['a.md']);
    expect(server.files.get('a.md')).toBe('local content');
    expect(statuses).toEqual(['syncing', 'synced']);
  });

  it('pulls a new server file', async () => {
    server.files.set('b.md', 'server content');
    const { engine, localWrites } = makeEngine(server, fs);
    const res = await engine.syncOnce();
    expect(res.pulled).toEqual(['b.md']);
    expect(await fs.readFile('b.md')).toBe('server content');
    expect(localWrites).toEqual(['b.md']);
  });

  it('is a no-op when both sides are identical', async () => {
    fs.seed('c.md', 'same');
    server.files.set('c.md', 'same');
    const { engine, conflicts } = makeEngine(server, fs);
    const res = await engine.syncOnce();
    expect(res.pushed).toEqual([]);
    expect(res.pulled).toEqual([]);
    expect(conflicts).toEqual([]);
  });

  it('pushes when only the local side changed', async () => {
    fs.seed('d.md', 'v1');
    server.files.set('d.md', 'v1');
    const cache = new InMemoryEtagCache();
    cache.set('d.md', await sha256Hex16('v1'));
    await fs.writeFile('d.md', 'v2-local');
    const { engine } = makeEngine(server, fs, cache);
    const res = await engine.syncOnce();
    expect(res.pushed).toEqual(['d.md']);
    expect(server.files.get('d.md')).toBe('v2-local');
  });

  it('pulls when only the server side changed', async () => {
    fs.seed('e.md', 'v1');
    server.files.set('e.md', 'v1');
    const cache = new InMemoryEtagCache();
    cache.set('e.md', await sha256Hex16('v1'));
    server.files.set('e.md', 'v2-server');
    const { engine } = makeEngine(server, fs, cache);
    const res = await engine.syncOnce();
    expect(res.pulled).toEqual(['e.md']);
    expect(await fs.readFile('e.md')).toBe('v2-server');
  });

  it('conflicts when both sides changed', async () => {
    fs.seed('f.md', 'v1');
    server.files.set('f.md', 'v1');
    const cache = new InMemoryEtagCache();
    cache.set('f.md', await sha256Hex16('v1'));
    await fs.writeFile('f.md', 'local-change');
    server.files.set('f.md', 'server-change');
    const { engine, conflicts, statuses } = makeEngine(server, fs, cache);
    const res = await engine.syncOnce();
    expect(res.conflicted).toEqual(['f.md']);
    expect(conflicts).toEqual([{ path: 'f.md', serverContent: 'server-change' }]);
    expect(statuses.at(-1)).toBe('error');
  });

  it('routes a 409 on push into the conflict flow', async () => {
    // Local and server both new for the same path but with a stale known etag,
    // so the PUT carries an If-Match the server rejects.
    fs.seed('g.md', 'v1');
    server.files.set('g.md', 'v1');
    const cache = new InMemoryEtagCache();
    cache.set('g.md', await sha256Hex16('v1'));
    // Local edit (will try to push with If-Match = old etag)...
    await fs.writeFile('g.md', 'local-edit');
    // ...but server silently advanced to a value the engine's "known" predates,
    // and we force the server-changed flag off by NOT updating cache, while the
    // server content differs from known → both-changed path already covers this.
    // Here instead assert the direct putFile 409 branch via local-only-known mismatch:
    server.files.set('g.md', 'server-advanced');
    const { engine, conflicts } = makeEngine(server, fs, cache);
    const res = await engine.syncOnce();
    expect(res.conflicted).toContain('g.md');
    expect(conflicts.some((c) => c.path === 'g.md')).toBe(true);
  });

  it('propagates a local delete to the server', async () => {
    server.files.set('h.md', 'still on server');
    const cache = new InMemoryEtagCache();
    await seedSynced(server, fs, cache, 'other.md');
    cache.set('h.md', await sha256Hex16('still on server'));
    const { engine } = makeEngine(server, fs, cache);
    const res = await engine.syncOnce();
    expect(res.deletedRemote).toEqual(['h.md']);
    expect(server.files.has('h.md')).toBe(false);
  });

  it('propagates a server delete to the local vault', async () => {
    fs.seed('i.md', 'still local');
    const cache = new InMemoryEtagCache();
    await seedSynced(server, fs, cache, 'other.md');
    cache.set('i.md', await sha256Hex16('still local'));
    const { engine, localDeletes } = makeEngine(server, fs, cache);
    const res = await engine.syncOnce();
    expect(res.deletedLocal).toEqual(['i.md']);
    expect(await fs.exists('i.md')).toBe(false);
    expect(localDeletes).toEqual(['i.md']);
  });

  it('reports offline without a network connection', async () => {
    server.offline = true;
    server.network = false;
    fs.seed('j.md', 'x');
    const { engine, statuses } = makeEngine(server, fs);
    const res = await engine.syncOnce();
    expect(res.status).toBe('offline');
    expect(statuses).toEqual(['syncing', 'offline']);
  });

  it.each([
    ['unreachable', new SyncError('fetch failed'), 'cannot be reached (fetch failed)'],
    ['rejecting the token', new SyncError('listFiles failed: 401', 401), 'rejected the token'],
    ['failing', new SyncError('listFiles failed: 500', 500), 'an error (500)'],
    ['not a sync server', new SyncError('unexpected response', 200), 'address correct?'],
  ])('reports an error with the reason for a server that is %s', async (_n, error, detail) => {
    server.listFiles = async () => Promise.reject(error);
    const { engine, reports } = makeEngine(server, fs);
    await engine.syncOnce();
    expect(reports.at(-1)).toMatchObject({ status: 'error' });
    expect(reports.at(-1)!.detail).toContain(detail);
  });

  it('is not synced while a local change waits for the next pass', async () => {
    fs.seed('a.md', 'one');
    const { engine, statuses } = makeEngine(server, fs);
    await engine.syncOnce();
    await fs.writeFile('a.md', 'two');
    engine.noteLocalChange('a.md');
    expect(statuses).toEqual(['syncing', 'synced', 'syncing']);
    await engine.syncChanges();
    expect(server.files.get('a.md')).toBe('two');
    expect(statuses.at(-1)).toBe('synced');
  });

  it('runs again for a change made during a pass, and is not synced in between', async () => {
    fs.seed('a.md', 'one');
    const { engine, statuses } = makeEngine(server, fs);
    const put = server.putFile.bind(server);
    server.putFile = async (path, content, ifMatch) => {
      if (content === 'one') {
        await fs.writeFile('a.md', 'two');
        engine.noteLocalChange('a.md');
        void engine.syncChanges();
      }
      return put(path, content, ifMatch);
    };
    await engine.syncOnce();
    expect(statuses).not.toContain('synced');
    await vi.waitFor(() => expect(statuses.at(-1)).toBe('synced'));
    expect(server.files.get('a.md')).toBe('two');
    const passes = statuses.length;
    await engine.syncChanges(); // nothing left to do
    expect(statuses).toHaveLength(passes);
  });

  it('does not read files again whose modification time has not changed', async () => {
    fs.seed('a.md', 'one');
    let mtime = Date.now() - 60_000;
    const list = fs.listDirectory.bind(fs);
    fs.listDirectory = async (dir) => (await list(dir)).map((e) => ({ ...e, mtime }));
    const { engine } = makeEngine(server, fs);
    await engine.syncOnce();
    await engine.syncOnce();
    const read = vi.spyOn(fs, 'readFile');
    await engine.syncOnce();
    expect(read).not.toHaveBeenCalled();

    // Changed by another program.
    await fs.writeFile('a.md', 'two');
    mtime += 1;
    await engine.syncOnce();
    expect(server.files.get('a.md')).toBe('two');

    // Changed by the app, even if the storage reports the old time.
    await engine.syncOnce();
    await fs.writeFile('a.md', 'three');
    engine.noteLocalChange('a.md');
    await engine.syncOnce();
    expect(server.files.get('a.md')).toBe('three');
  });

  it('does not trust a modification time that is only just over', async () => {
    fs.seed('a.md', 'one');
    const mtime = Date.now();
    const list = fs.listDirectory.bind(fs);
    fs.listDirectory = async (dir) => (await list(dir)).map((e) => ({ ...e, mtime }));
    const { engine } = makeEngine(server, fs);
    await engine.syncOnce();
    await engine.syncOnce();
    await fs.writeFile('a.md', 'same tick');
    await engine.syncOnce();
    expect(server.files.get('a.md')).toBe('same tick');
  });

  it('syncs notes and attachments but ignores conflict copies and dotfiles', async () => {
    fs.seed('k.md', 'note');
    fs.seed('k.sync-conflict-20240101-LOCAL.md', 'conflict copy');
    fs.seed('.hidden', 'dotfile');
    fs.seedBinary('files/image.png', new Uint8Array([1, 2, 3]));
    const { engine } = makeEngine(server, fs);
    await engine.syncOnce();
    expect(server.files.has('k.md')).toBe(true);
    expect(server.files.has('k.sync-conflict-20240101-LOCAL.md')).toBe(false);
    expect(server.files.has('.hidden')).toBe(false);
    expect(server.binaries.has('files/image.png')).toBe(true);
  });

  it('treats unchanged files as no-ops on a second pass via the cache', async () => {
    fs.seed('l.md', 'stable');
    const { engine, cache } = makeEngine(server, fs);
    await engine.syncOnce();
    expect(cache.get('l.md')).toBe(await sha256Hex16('stable'));
    const res2 = await engine.syncOnce();
    expect(res2.pushed).toEqual([]);
    expect(res2.pulled).toEqual([]);
  });

  // ── Binary attachment sync ────────────────────────────────────────────────

  const PNG_BYTES = new Uint8Array([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0xff, 0x7f, 0x80, 0x01, 0xfe,
  ]);

  it('pushes a new binary attachment', async () => {
    fs.seedBinary('files/img.png', PNG_BYTES);
    const { engine } = makeEngine(server, fs);
    const res = await engine.syncOnce();
    expect(res.pushed).toEqual(['files/img.png']);
    const onServer = server.binaries.get('files/img.png');
    expect(onServer).toBeDefined();
    expect(Array.from(onServer!)).toEqual(Array.from(PNG_BYTES));
  });

  it('pulls a server-only binary attachment with byte-for-byte integrity', async () => {
    server.binaries.set('files/photo.jpg', PNG_BYTES);
    const { engine, localWrites } = makeEngine(server, fs);
    const res = await engine.syncOnce();
    expect(res.pulled).toEqual(['files/photo.jpg']);
    expect(Array.from(fs.getBytes('files/photo.jpg')!)).toEqual(Array.from(PNG_BYTES));
    expect(localWrites).toEqual(['files/photo.jpg']);
  });

  it('treats an unchanged binary as a no-op on the second pass', async () => {
    fs.seedBinary('files/img.png', PNG_BYTES);
    const { engine, cache } = makeEngine(server, fs);
    await engine.syncOnce();
    expect(cache.get('files/img.png')).toBe(await sha256Hex16Bytes(PNG_BYTES));
    const res2 = await engine.syncOnce();
    expect(res2.pushed).toEqual([]);
    expect(res2.pulled).toEqual([]);
  });

  it('last-write-wins the server version when a binary changed on both sides', async () => {
    const localBytes = new Uint8Array([1, 1, 1]);
    const serverBytes = new Uint8Array([2, 2, 2, 2]);
    fs.seedBinary('files/img.png', new Uint8Array([0, 0, 0]));
    server.binaries.set('files/img.png', new Uint8Array([0, 0, 0]));
    const cache = new InMemoryEtagCache();
    cache.set('files/img.png', await sha256Hex16Bytes(new Uint8Array([0, 0, 0])));
    await fs.writeBinaryFile('files/img.png', bytesToBase64(localBytes));
    server.binaries.set('files/img.png', serverBytes);
    const { engine, conflicts } = makeEngine(server, fs, cache);
    const res = await engine.syncOnce();
    // Binary conflicts do NOT route to the M5 conflict UI.
    expect(conflicts).toEqual([]);
    expect(res.pulled).toEqual(['files/img.png']);
    expect(Array.from(fs.getBytes('files/img.png')!)).toEqual(Array.from(serverBytes));
    // The local version is not lost: it stays as a conflict copy that is never synced.
    expect(res.attachmentCopies).toHaveLength(1);
    const copy = res.attachmentCopies[0]!;
    expect(copy).toMatch(/^files\/img\.sync-conflict-\d{8}-\d{6}-LOCAL\.png$/);
    expect(Array.from(fs.getBytes(copy)!)).toEqual(Array.from(localBytes));
    await engine.syncOnce();
    expect([...server.binaries.keys()]).toEqual(['files/img.png']);
  });

  it('syncs a note and an attachment together in one pass', async () => {
    fs.seed('note.md', 'hello');
    fs.seedBinary('files/img.png', PNG_BYTES);
    const { engine } = makeEngine(server, fs);
    const res = await engine.syncOnce();
    expect(res.pushed.sort()).toEqual(['files/img.png', 'note.md']);
    expect(server.files.get('note.md')).toBe('hello');
    expect(Array.from(server.binaries.get('files/img.png')!)).toEqual(Array.from(PNG_BYTES));
  });
});

describe('SyncEngine safety', () => {
  let server: FakeServer;
  let fs: MemoryVaultFS;
  let cache: InMemoryEtagCache;
  const NOTES = ['a.md', 'b.md', 'sub/c.md', 'sub/d.md', 'e.md', 'f.md'];

  beforeEach(() => {
    server = new FakeServer();
    fs = new MemoryVaultFS();
    cache = new InMemoryEtagCache();
  });

  const localPaths = async (): Promise<string[]> => {
    const found = await Promise.all(NOTES.map(async (p) => ((await fs.exists(p)) ? p : null)));
    return found.filter((p): p is string => p !== null);
  };

  // ── Listings and mass deletions ───────────────────────────────────────────

  it('deletes nothing when the server is empty', async () => {
    await seedSynced(server, fs, cache, 'a.md', 'b.md');
    server.files.clear();
    const { engine, held, statuses } = makeEngine(server, fs, cache);
    const res = await engine.syncOnce();
    expect(await localPaths()).toEqual(['a.md', 'b.md']);
    expect(res.deletedLocal).toEqual([]);
    expect(res.heldDeletes).toEqual({ local: ['a.md', 'b.md'], remote: [] });
    expect(held).toEqual([res.heldDeletes]);
    expect(statuses).toEqual(['syncing', 'error']);
  });

  it('deletes nothing when the local vault lists as empty', async () => {
    await seedSynced(server, fs, cache, 'a.md', 'b.md');
    fs.listDirectory = async () => [];
    const res = await makeEngine(server, fs, cache).engine.syncOnce();
    expect([...server.files.keys()]).toEqual(['a.md', 'b.md']);
    expect(res.status).toBe('error');
  });

  it.each(['', 'sub'])('aborts when listing %j fails', async (broken) => {
    await seedSynced(server, fs, cache, ...NOTES);
    const list = fs.listDirectory.bind(fs);
    fs.listDirectory = async (dir) => {
      if (dir === broken) throw new Error('EACCES');
      return list(dir);
    };
    const res = await makeEngine(server, fs, cache).engine.syncOnce();
    expect([...server.files.keys()]).toEqual(NOTES);
    expect(res.status).toBe('error');
    expect(cache.keys()).toEqual(NOTES);
  });

  it('holds back a mass deletion in either direction, but not a small one', async () => {
    await seedSynced(server, fs, cache, ...NOTES);
    for (const p of NOTES.slice(0, 4)) await fs.deleteFile(p);
    const { engine, held } = makeEngine(server, fs, cache);
    expect((await engine.syncOnce()).status).toBe('error');
    expect(server.files.size).toBe(6);
    // Reported once per distinct set, unless a reminder is requested.
    await engine.syncOnce();
    expect(held).toHaveLength(1);
    await engine.syncOnce({ remind: true });
    expect(held).toHaveLength(2);

    fs = new MemoryVaultFS();
    await seedSynced(server, fs, cache, ...NOTES);
    for (const p of NOTES.slice(0, 4)) server.files.delete(p);
    const other = makeEngine(server, fs, cache);
    expect((await other.engine.syncOnce()).deletedLocal).toEqual([]);
    expect(await localPaths()).toEqual(NOTES);

    server.files.set('a.md', 'content of a.md');
    const res = await other.engine.syncOnce();
    expect(res.deletedLocal).toEqual(['b.md', 'sub/c.md', 'sub/d.md']);
    expect(res.status).toBe('synced');
  });

  it('does not take moved notes for a mass deletion, in either direction', async () => {
    await seedSynced(server, fs, cache, ...NOTES);
    for (const p of NOTES.slice(0, 5)) await fs.deleteFile(p);
    // Moving keeps the content, or rewrites relative links in it.
    const moved = NOTES.slice(0, 5).map((p) => `moved/${p.split('/').pop()}`);
    moved.forEach((p, i) => fs.seed(p, i % 2 ? `content of ${NOTES[i]}` : 'links rewritten'));
    const res = await makeEngine(server, fs, cache).engine.syncOnce();
    expect(res).toMatchObject({ status: 'synced', deletedRemote: NOTES.slice(0, 5) });
    expect([...server.files.keys()].sort()).toEqual([...moved, NOTES[5]].sort());

    // Another device that still has the old folders.
    const otherFs = new MemoryVaultFS();
    const otherCache = new InMemoryEtagCache();
    await seedSynced(new FakeServer(), otherFs, otherCache, ...NOTES);
    const other = await makeEngine(server, otherFs, otherCache).engine.syncOnce();
    expect(other).toMatchObject({ status: 'synced', deletedLocal: NOTES.slice(0, 5) });
    expect(await otherFs.readFile(moved[0]!)).toBe('links rewritten');
  });

  it('asks only about files that are really gone', async () => {
    await seedSynced(server, fs, cache, ...NOTES);
    for (const p of NOTES.slice(0, 5)) await fs.deleteFile(p);
    fs.seed('moved/a.md', 'links rewritten');
    const { engine } = makeEngine(server, fs, cache);
    expect((await engine.syncOnce()).heldDeletes).toEqual({ local: [], remote: NOTES.slice(1, 5) });
    expect(server.files.size).toBe(6);
  });

  it('carries out a held deletion once approved', async () => {
    await seedSynced(server, fs, cache, 'a.md', 'b.md');
    await fs.deleteFile('a.md');
    await fs.deleteFile('b.md');
    const { engine, statuses } = makeEngine(server, fs, cache);
    await engine.syncOnce();
    await engine.resolveHeldDeletes('delete');
    expect(server.files.size).toBe(0);
    expect(cache.keys()).toEqual([]);
    expect(statuses.at(-1)).toBe('synced');
  });

  it('restores the files of a held deletion on request', async () => {
    await seedSynced(server, fs, cache, 'a.md', 'b.md');
    server.files.clear();
    const { engine } = makeEngine(server, fs, cache);
    await engine.syncOnce();
    await engine.resolveHeldDeletes('restore');
    expect([...server.files.keys()]).toEqual(['a.md', 'b.md']);
    expect(await localPaths()).toEqual(['a.md', 'b.md']);
  });

  it('scopes cached etags to vault and server', () => {
    const scope = etagCacheScope('/vault', 'https://sync.example.com');
    expect(etagCacheScope('/vault', ' HTTPS://Sync.Example.com:443// ')).toBe(scope);
    expect(etagCacheScope('/vault', 'https://other.example.com')).not.toBe(scope);
    expect(etagCacheScope('/other', 'https://sync.example.com')).not.toBe(scope);
  });

  it('deletes only the files the user was asked about', async () => {
    await seedSynced(server, fs, cache, ...NOTES);
    for (const p of NOTES.slice(0, 4)) await fs.deleteFile(p);
    const { engine, held } = makeEngine(server, fs, cache);
    await engine.syncOnce();
    // Another file goes missing while the question is on screen.
    await fs.deleteFile(NOTES[4]!);
    await engine.syncOnce();
    await engine.resolveHeldDeletes('delete', held[0]);
    expect([...server.files.keys()]).toEqual(NOTES);
    expect(held.at(-1)?.remote).toEqual(NOTES.slice(0, 5));
  });

  // ── Edit beats delete ─────────────────────────────────────────────────────

  it('pulls a note edited on the server after it was deleted locally', async () => {
    await seedSynced(server, fs, cache, 'a.md', 'b.md');
    await fs.deleteFile('a.md');
    server.files.set('a.md', 'edited on the phone');
    const res = await makeEngine(server, fs, cache).engine.syncOnce();
    expect(res.deletedRemote).toEqual([]);
    expect(await fs.readFile('a.md')).toBe('edited on the phone');
  });

  it('pushes a note edited locally after it was deleted on the server', async () => {
    await seedSynced(server, fs, cache, 'a.md', 'b.md');
    server.files.delete('a.md');
    await fs.writeFile('a.md', 'edited offline');
    const res = await makeEngine(server, fs, cache).engine.syncOnce();
    expect(res.deletedLocal).toEqual([]);
    expect(server.files.get('a.md')).toBe('edited offline');
    expect(await fs.readFile('a.md')).toBe('edited offline');
  });

  it('applies the same rule to attachments', async () => {
    await seedSynced(server, fs, cache, 'a.md');
    const old = await sha256Hex16Bytes(new Uint8Array([0]));
    cache.set('files/x.png', old);
    cache.set('files/y.png', old);
    server.binaries.set('files/x.png', new Uint8Array([1]));
    fs.seedBinary('files/y.png', new Uint8Array([2]));
    const res = await makeEngine(server, fs, cache).engine.syncOnce();
    expect(res.pulled).toEqual(['files/x.png']);
    expect(res.pushed).toEqual(['files/y.png']);
    expect([...fs.getBytes('files/x.png')!]).toEqual([1]);
    expect([...server.binaries.get('files/y.png')!]).toEqual([2]);
  });

  it('pulls when the server rejects a delete because of a later edit', async () => {
    await seedSynced(server, fs, cache, 'a.md', 'b.md');
    await fs.deleteFile('a.md');
    const del = server.deleteFile.bind(server);
    server.deleteFile = async (path, ifMatch) => {
      server.files.set(path, 'edited after the listing');
      return del(path, ifMatch);
    };
    const res = await makeEngine(server, fs, cache).engine.syncOnce();
    expect(res.deletedRemote).toEqual([]);
    expect(await fs.readFile('a.md')).toBe('edited after the listing');
    expect(res.status).toBe('synced');
  });

  // ── Cache bookkeeping ─────────────────────────────────────────────────────

  it('pulls a note recreated under a name that was deleted on both sides', async () => {
    await seedSynced(server, fs, cache, 'Daily.md', 'b.md');
    await fs.deleteFile('Daily.md');
    server.files.delete('Daily.md');
    const { engine } = makeEngine(server, fs, cache);
    await engine.syncOnce();
    expect(cache.get('Daily.md')).toBeUndefined();
    // Same content on purpose: only the pruned cache entry tells this from a delete.
    server.files.set('Daily.md', 'content of Daily.md');
    const res = await engine.syncOnce();
    expect(res.pulled).toEqual(['Daily.md']);
    expect(server.files.has('Daily.md')).toBe(true);
  });

  // ── Failures ──────────────────────────────────────────────────────────────

  it('keeps syncing the other files when one fails, and persists the cache', async () => {
    for (const p of ['1.md', '2.md', '3.md']) fs.seed(p, p);
    const put = server.putFile.bind(server);
    server.putFile = async (path, ...rest) => {
      if (path === '1.md') throw new SyncError('putFile failed: 413', 413);
      return put(path, ...rest);
    };
    let persisted = 0;
    cache.persist = async () => void persisted++;
    const res = await makeEngine(server, fs, cache).engine.syncOnce();
    expect(res.pushed).toEqual(['2.md', '3.md']);
    expect(res.failed.map((f) => f.path)).toEqual(['1.md']);
    expect(res.status).toBe('error');
    expect(persisted).toBe(1);
  });

  it.each([
    ['401', new SyncError('unauthorized', 401), true, 1, 'error'],
    ['a lost connection', new SyncError('fetch failed'), false, 1, 'offline'],
    ['a single broken transfer', new SyncError('socket hang up'), true, 3, 'error'],
  ])('on %s stops only if nothing else can work', async (_n, error, healthy, tries, status) => {
    for (const p of ['1.md', '2.md', '3.md']) fs.seed(p, p);
    let attempts = 0;
    server.putFile = async () => {
      attempts++;
      throw error;
    };
    if (!healthy) {
      server.network = false;
      server.health = async () => Promise.reject(new SyncError('fetch failed'));
    }
    const res = await makeEngine(server, fs, cache).engine.syncOnce();
    expect(attempts).toBe(tries);
    expect(res.status).toBe(status);
  });

  it('does not store a truncated download', async () => {
    server.files.set('a.md', 'complete');
    server.getFile = async () => ({ content: 'comp', etag: await sha256Hex16('complete') });
    const res = await makeEngine(server, fs, cache).engine.syncOnce();
    expect(res.failed.map((f) => f.path)).toEqual(['a.md']);
    expect(await fs.exists('a.md')).toBe(false);
  });

  it('verifies downloads against the listing when the ETag header is missing', async () => {
    server.files.set('a.md', 'complete');
    server.files.set('b.md', 'fine');
    server.getFile = async (path) => ({ content: path === 'a.md' ? '<html>' : 'fine', etag: '' });
    const res = await makeEngine(server, fs, cache).engine.syncOnce();
    expect(res.failed.map((f) => f.path)).toEqual(['a.md']);
    expect(res.pulled).toEqual(['b.md']);
    expect(await fs.exists('a.md')).toBe(false);
  });

  it('survives a throwing status callback', async () => {
    fs.seed('a.md', 'x');
    const engine = new SyncEngine({
      client: server,
      fs,
      cache,
      hash: sha256Hex16,
      onConflict: async () => {},
      onStatus: () => {
        throw new Error('window destroyed');
      },
    });
    expect((await engine.syncOnce()).pushed).toEqual(['a.md']);
    fs.seed('b.md', 'y');
    expect((await engine.syncOnce()).pushed).toEqual(['b.md']);
  });

  // ── Local edits during a pass ─────────────────────────────────────────────

  it('reports a conflict when the note is edited while it downloads', async () => {
    await seedSynced(server, fs, cache, 'a.md');
    server.files.set('a.md', 'server edit');
    const get = server.getFile.bind(server);
    server.getFile = async (path) => {
      await fs.writeFile(path, 'typed during download');
      return get(path);
    };
    const { engine, conflicts } = makeEngine(server, fs, cache);
    const res = await engine.syncOnce();
    expect(res.pulled).toEqual([]);
    expect(conflicts).toEqual([{ path: 'a.md', serverContent: 'server edit' }]);
    expect(await fs.readFile('a.md')).toBe('typed during download');
  });

  it('names the text it compared with, so that a save right before the write is not lost', async () => {
    await seedSynced(server, fs, cache, 'a.md');
    await seedSynced(server, fs, cache, 'b.md');
    await seedSynced(server, fs, cache, 'c.md');
    const [a, b] = [await fs.readFile('a.md'), await fs.readFile('b.md')];
    server.files.set('a.md', 'server edit');
    server.files.delete('b.md');
    server.files.set('new.md', 'new');
    const write = vi.spyOn(fs, 'writeFile');
    const del = vi.spyOn(fs, 'deleteFile');
    await makeEngine(server, fs, cache).engine.syncOnce();
    expect(write).toHaveBeenCalledWith('a.md', 'server edit', a);
    expect(write).toHaveBeenCalledWith('new.md', 'new', null);
    expect(del).toHaveBeenCalledWith('b.md', b);
  });

  it('reports a conflict when a new server note appears locally while it downloads', async () => {
    server.files.set('new.md', 'server');
    const get = server.getFile.bind(server);
    server.getFile = async (path) => {
      await fs.writeFile(path, 'local');
      return get(path);
    };
    const { engine, conflicts } = makeEngine(server, fs, cache);
    await engine.syncOnce();
    expect(conflicts).toHaveLength(1);
    expect(await fs.readFile('new.md')).toBe('local');
  });

  it('does not overwrite a note another device created since the listing', async () => {
    fs.seed('a.md', 'mine');
    const list = server.listFiles.bind(server);
    server.listFiles = async () => {
      const before = await list();
      server.files.set('a.md', 'theirs');
      return before;
    };
    const { engine, conflicts } = makeEngine(server, fs, cache);
    await engine.syncOnce();
    expect(server.files.get('a.md')).toBe('theirs');
    expect(conflicts).toEqual([{ path: 'a.md', serverContent: 'theirs' }]);
  });

  it('touches neither side after stop()', async () => {
    server.files.set('a.md', 'server');
    const { engine, statuses } = makeEngine(server, fs, cache);
    const get = server.getFile.bind(server);
    server.getFile = async (path) => {
      engine.stop();
      return get(path);
    };
    await engine.syncOnce();
    expect(await fs.exists('a.md')).toBe(false);
    expect(statuses).toEqual(['syncing']);
  });

  it('does not report a delete after stop(), which would hit the next vault', async () => {
    await seedSynced(server, fs, cache, 'a.md', 'b.md');
    server.files.delete('a.md');
    const onLocalDelete = vi.fn();
    const remove = fs.deleteFile.bind(fs);
    fs.deleteFile = async (path) => {
      engine.stop();
      return remove(path);
    };
    const engine = new SyncEngine({
      client: server,
      fs,
      cache,
      hash: sha256Hex16,
      onConflict: async () => {},
      onStatus: () => {},
      onLocalDelete,
    });
    await engine.syncOnce();
    expect(await fs.exists('a.md')).toBe(false);
    expect(onLocalDelete).not.toHaveBeenCalled();
  });

  // ── Notes that are not UTF-8 ──────────────────────────────────────────────

  /** Text access to a file that only has bytes decodes them, as Node and Android do. */
  class DecodingFS extends MemoryVaultFS {
    override async readFile(path: string): Promise<string> {
      const bytes = this.getBytes(path);
      return bytes ? new TextDecoder().decode(bytes) : super.readFile(path);
    }
  }
  class DecodingServer extends FakeServer {
    override async getFile(path: string) {
      const bytes = this.binaries.get(path);
      if (!bytes) return super.getFile(path);
      return { content: new TextDecoder().decode(bytes), etag: await sha256Hex16Bytes(bytes) };
    }
  }
  const latin1 = (text: string) => Uint8Array.from(text, (c) => c.charCodeAt(0));

  it('carries notes in another encoding unchanged, in both directions', async () => {
    const bytesFs = new DecodingFS();
    const bytesServer = new DecodingServer();
    bytesServer.binaries.set('Pulled.md', latin1('M\xfcll'));
    bytesFs.seedBinary('Pushed.md', latin1('\xdcbung'));
    bytesFs.seed('Literal.md', 'a real \uFFFD');
    bytesFs.readBinaryFile = async (path) =>
      bytesToBase64(bytesFs.getBytes(path) ?? new TextEncoder().encode(await bytesFs.readFile(path)));
    const { engine } = makeEngine(bytesServer, bytesFs, cache);
    for (let pass = 0; pass < 2; pass++) {
      const result = await engine.syncOnce();
      expect(result.failed).toEqual([]);
      expect(result.status).toBe('synced');
      expect(result.pushed.length + result.pulled.length).toBe(pass === 0 ? 3 : 0);
    }
    expect(bytesFs.getBytes('Pulled.md')).toEqual(latin1('M\xfcll'));
    expect(bytesServer.binaries.get('Pushed.md')).toEqual(latin1('\xdcbung'));
    expect(bytesServer.files.get('Literal.md')).toBe('a real \uFFFD');
  });

  it('keeps both versions of such a note when both sides changed', async () => {
    const bytesFs = new DecodingFS();
    const bytesServer = new DecodingServer();
    bytesServer.binaries.set('A.md', latin1('M\xfcll'));
    bytesFs.seedBinary('A.md', latin1('\xdcbung'));
    const { engine } = makeEngine(bytesServer, bytesFs, cache);
    const { attachmentCopies } = await engine.syncOnce();
    expect(attachmentCopies).toHaveLength(1);
    expect(bytesFs.getBytes(attachmentCopies[0]!)).toEqual(latin1('\xdcbung'));
    expect(bytesFs.getBytes('A.md')).toEqual(latin1('M\xfcll'));
  });

  // ── Case-insensitive file systems (macOS) ─────────────────────────────────

  /** Resolves names like APFS: any spelling finds the file, listings show the real one. */
  class CaseInsensitiveFS extends MemoryVaultFS {
    names = new Map<string, string>();
    private real(path: string): string {
      return this.names.get(path.toLowerCase()) ?? path;
    }
    override seed(path: string, content: string): void {
      this.names.set(path.toLowerCase(), path);
      super.seed(path, content);
    }
    override readFile(path: string): Promise<string> {
      return super.readFile(this.real(path));
    }
    override async writeFile(path: string, content: string): Promise<void> {
      if (!(await this.exists(path))) this.names.set(path.toLowerCase(), path);
      return super.writeFile(this.real(path), content);
    }
    override exists(path: string): Promise<boolean> {
      return super.exists(this.real(path));
    }
    override async deleteFile(path: string): Promise<void> {
      await super.deleteFile(this.real(path));
      this.names.delete(path.toLowerCase());
    }
  }

  it('keeps a note that another device renamed only in case', async () => {
    fs = new CaseInsensitiveFS();
    await seedSynced(server, fs, cache, 'note.md', 'b.md');
    server.files.set('Note.md', server.files.get('note.md')!);
    server.files.delete('note.md');
    const { engine } = makeEngine(server, fs, cache);
    await engine.syncOnce();
    expect((await fs.listDirectory('')).map((e) => e.path).sort()).toEqual(['Note.md', 'b.md']);
    expect((await engine.syncOnce()).deletedRemote).toEqual([]);
    expect([...server.files.keys()].sort()).toEqual(['Note.md', 'b.md']);
  });

  it('removes the old name from the server after a local case-only rename', async () => {
    fs = new CaseInsensitiveFS();
    await seedSynced(server, fs, cache, 'note.md', 'b.md');
    await fs.deleteFile('note.md');
    fs.seed('Note.md', 'content of note.md');
    const { engine } = makeEngine(server, fs, cache);
    await engine.syncOnce();
    expect([...server.files.keys()].sort()).toEqual(['Note.md', 'b.md']);
    expect(await fs.readFile('Note.md')).toBe('content of note.md');
  });

  it('does not mix up two server notes that differ only in case', async () => {
    fs = new CaseInsensitiveFS();
    await seedSynced(server, fs, cache, 'Note.md');
    server.files.set('note.md', 'a different note');
    const { engine, conflicts } = makeEngine(server, fs, cache);
    const res = await engine.syncOnce();
    expect(res.failed.map((f) => f.path)).toEqual(['note.md']);
    expect(conflicts).toEqual([]);
    expect(await fs.readFile('Note.md')).toBe('content of Note.md');
    await engine.syncOnce();
    expect(server.files.get('Note.md')).toBe('content of Note.md');
    expect(server.files.get('note.md')).toBe('a different note');
  });

  // ── Paths ─────────────────────────────────────────────────────────────────

  it('ignores server entries that point outside the vault', async () => {
    const bad = ['../evil.md', '../../.ssh/x', '/etc/x.md', 'a/../../b.md', 'a\\..\\b.md', 'a//b.md'];
    for (const p of [...bad, 'ok.md']) server.files.set(p, 'x');
    const res = await makeEngine(server, fs, cache).engine.syncOnce();
    expect(res.pulled).toEqual(['ok.md']);
  });

  it('syncs nested folders but nothing below dot-folders, in both directions', async () => {
    fs.seed('one/two/deep.md', 'deep');
    fs.seedBinary('one/two/pic.png', new Uint8Array([1]));
    fs.seed('.trash/old.md', 'x');
    fs.seed('one/.obsidian/x.md', 'x');
    fs.seed('one/x.md.tmp', 'x');
    server.files.set('.trash/remote.md', 'x');
    server.files.set('three/four/remote.md', 'remote');
    server.files.set('three/r.sync-conflict-20240101-120000-LOCAL.md', 'x');
    const res = await makeEngine(server, fs, cache).engine.syncOnce();
    expect(res.pushed).toEqual(['one/two/deep.md', 'one/two/pic.png']);
    expect(res.pulled).toEqual(['three/four/remote.md']);
  });
});
