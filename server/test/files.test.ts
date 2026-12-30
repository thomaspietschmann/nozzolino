import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import request from 'supertest';
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildApp } from '../src/app';
import { computeEtag } from '../src/etag';

const TOKEN = 'secret-token';
const AUTH = `Bearer ${TOKEN}`;

describe('/api/files', () => {
  let dir: string;
  let app: ReturnType<typeof buildApp>;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'srv-files-'));
    app = buildApp({ vaultDir: dir, syncToken: TOKEN });
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('answers the connection test of the apps with 404 only if the token is right', async () => {
    const probe = '/api/files/.connection-test';
    expect((await request(app).get(probe).set('Authorization', AUTH)).status).toBe(404);
    expect((await request(app).get(probe).set('Authorization', 'Bearer x')).status).toBe(401);
  });

  it('happy path: empty → put → get → list → delete', async () => {
    // Empty
    let list = await request(app).get('/api/files').set('Authorization', AUTH);
    expect(list.status).toBe(200);
    expect(list.body).toEqual([]);

    // Put
    const put = await request(app)
      .put('/api/files/foo.md')
      .set('Authorization', AUTH)
      .set('Content-Type', 'text/markdown')
      .send('# Hello');
    expect(put.status).toBe(200);
    expect(put.body.path).toBe('foo.md');
    expect(put.body.etag).toBe(computeEtag('# Hello'));
    expect(put.headers.etag).toBe(computeEtag('# Hello'));

    // Get back (binary response → blob so res.body is a Buffer)
    const get = await request(app)
      .get('/api/files/foo.md')
      .set('Authorization', AUTH)
      .responseType('blob');
    expect(get.status).toBe(200);
    expect(get.body.toString('utf8')).toBe('# Hello');
    expect(get.headers.etag).toBe(computeEtag('# Hello'));

    // List
    list = await request(app).get('/api/files').set('Authorization', AUTH);
    expect(list.body).toHaveLength(1);
    expect(list.body[0]).toMatchObject({ path: 'foo.md', etag: computeEtag('# Hello') });
    expect(typeof list.body[0].mtime).toBe('number');

    // Delete
    const del = await request(app).delete('/api/files/foo.md').set('Authorization', AUTH);
    expect(del.status).toBe(200);
    const after = await request(app).get('/api/files').set('Authorization', AUTH);
    expect(after.body).toEqual([]);
  });

  it('supports nested paths', async () => {
    await request(app)
      .put('/api/files/projects/sub/x.md')
      .set('Authorization', AUTH)
      .send('nested');
    const get = await request(app)
      .get('/api/files/projects/sub/x.md')
      .set('Authorization', AUTH)
      .responseType('blob');
    expect(get.status).toBe(200);
    expect(get.body.toString('utf8')).toBe('nested');
  });

  it('409 on stale If-Match, returns current server content', async () => {
    const put1 = await request(app)
      .put('/api/files/note.md')
      .set('Authorization', AUTH)
      .send('original');
    const etag1 = put1.body.etag;

    // Someone else writes (advances the server etag).
    await request(app)
      .put('/api/files/note.md')
      .set('Authorization', AUTH)
      .set('If-Match', etag1)
      .send('server-side update');

    // Our stale write with the old etag → conflict.
    const conflict = await request(app)
      .put('/api/files/note.md')
      .set('Authorization', AUTH)
      .set('If-Match', etag1)
      .responseType('blob')
      .send('my local change');
    expect(conflict.status).toBe(409);
    expect(conflict.body.toString('utf8')).toBe('server-side update');
    expect(conflict.headers.etag).toBe(computeEtag('server-side update'));
  });

  it('allows write of a new file without If-Match', async () => {
    const res = await request(app)
      .put('/api/files/fresh.md')
      .set('Authorization', AUTH)
      .send('brand new');
    expect(res.status).toBe(200);
  });

  it('401 without/with wrong token on /api/files', async () => {
    expect((await request(app).get('/api/files')).status).toBe(401);
    expect(
      (await request(app).get('/api/files').set('Authorization', 'Bearer nope')).status,
    ).toBe(401);
    expect(
      (await request(app).put('/api/files/x.md').set('Authorization', 'Bearer nope').send('x'))
        .status,
    ).toBe(401);
  });

  it('answers wrong tokens slowly', async () => {
    const start = performance.now();
    await request(app).get('/api/files').set('Authorization', 'Bearer nope');
    expect(performance.now() - start).toBeGreaterThan(400);
  });

  it('does not follow symbolic links', async () => {
    const outside = await mkdtemp(join(tmpdir(), 'srv-outside-'));
    try {
      await writeFile(join(outside, 'secret.txt'), 'secret');
      await symlink(outside, join(dir, 'folder'));
      await symlink(join(outside, 'secret.txt'), join(dir, 'file.txt'));
      for (const path of ['folder/secret.txt', 'file.txt', 'folder/new.txt', 'folder/new/x.txt']) {
        const url = `/api/files/${path}`;
        expect((await request(app).get(url).set('Authorization', AUTH)).status, path).toBe(400);
        expect((await request(app).put(url).set('Authorization', AUTH).send('x')).status, path).toBe(400);
        expect((await request(app).delete(url).set('Authorization', AUTH)).status, path).toBe(400);
      }
      expect(await readdir(outside)).toEqual(['secret.txt']);
      expect(await readFile(join(outside, 'secret.txt'), 'utf8')).toBe('secret');
    } finally {
      await rm(outside, { recursive: true });
    }
  });

  it('404 for missing file on GET and DELETE', async () => {
    expect(
      (await request(app).get('/api/files/missing.md').set('Authorization', AUTH)).status,
    ).toBe(404);
    expect(
      (await request(app).delete('/api/files/missing.md').set('Authorization', AUTH)).status,
    ).toBe(404);
  });

  it('rejects path traversal and .meta access', async () => {
    expect(
      (await request(app).get('/api/files/..%2F..%2Fetc%2Fpasswd').set('Authorization', AUTH))
        .status,
    ).toBe(400);
    expect(
      (await request(app).get('/api/files/.meta/foo.md.json').set('Authorization', AUTH))
        .status,
    ).toBe(400);
    for (const method of ['put', 'delete'] as const) {
      expect((await request(app)[method]('/api/files').set('Authorization', AUTH)).status).toBe(400);
    }
    // Files under .meta are never listed.
    await request(app).put('/api/files/real.md').set('Authorization', AUTH).send('real');
    const list = await request(app).get('/api/files').set('Authorization', AUTH);
    expect(list.body.every((e: { path: string }) => !e.path.startsWith('.meta'))).toBe(true);
  });

  const put = (path: string, body: string) =>
    request(app)
      .put(`/api/files/${path}`)
      .set('Authorization', AUTH)
      .set('Content-Type', 'application/octet-stream')
      .send(body);
  const listPaths = async (): Promise<string[]> => {
    const res = await request(app).get('/api/files').set('Authorization', AUTH);
    return (res.body as { path: string }[]).map((e) => e.path);
  };

  it('409 on DELETE with a stale If-Match, keeps the file', async () => {
    const etag1 = (await put('note.md', 'original')).body.etag;
    const etag2 = (await put('note.md', 'edited elsewhere')).body.etag;

    const stale = await request(app)
      .delete('/api/files/note.md')
      .set('Authorization', AUTH)
      .set('If-Match', etag1);
    expect(stale.status).toBe(409);
    expect(stale.headers.etag).toBe(etag2);
    expect(await listPaths()).toEqual(['note.md']);

    const fresh = await request(app)
      .delete('/api/files/note.md')
      .set('Authorization', AUTH)
      .set('If-Match', etag2);
    expect(fresh.status).toBe(200);
    expect(await listPaths()).toEqual([]);
  });

  it('409 on a create-only PUT when the file already exists', async () => {
    await put('note.md', 'first');
    const res = await put('note.md', 'second').set('If-None-Match', '*').responseType('blob');
    expect(res.status).toBe(409);
    expect(res.body.toString('utf8')).toBe('first');
    expect((await put('other.md', 'new').set('If-None-Match', '*')).status).toBe(200);
  });

  it('lets only one of several concurrent PUTs with the same If-Match win', async () => {
    const etag = (await put('race.md', 'base')).body.etag;
    const results = await Promise.all(
      ['one', 'two', 'three'].map((body) => put('race.md', body).set('If-Match', etag)),
    );
    expect(results.map((r) => r.status).sort()).toEqual([200, 409, 409]);
  });

  it.each(['100% done.md', '50%25 off.md', 'a%2Fb.md'])(
    'stores %s under exactly that name',
    async (name) => {
      expect((await put(encodeURIComponent(name), 'x')).status).toBe(200);
      expect(await listPaths()).toEqual([name]);
    },
  );

  it('500 instead of an empty list when the vault directory is missing', async () => {
    await rm(dir, { recursive: true, force: true });
    const res = await request(app).get('/api/files').set('Authorization', AUTH);
    expect(res.status).toBe(500);
    // An upload must not recreate an unmounted vault root either.
    expect((await put('a.md', 'x')).status).toBe(500);
  });

  it.skipIf(process.getuid?.() === 0)(
    '500 when a subdirectory is unreadable; an unreadable file stays listed',
    async () => {
      await put('sub/a.md', 'a');
      await writeFile(join(dir, 'locked.md'), 'locked');
      await chmod(join(dir, 'locked.md'), 0o000);
      expect(await listPaths()).toEqual(['locked.md', 'sub/a.md']);

      await chmod(join(dir, 'sub'), 0o000);
      const res = await request(app).get('/api/files').set('Authorization', AUTH);
      await chmod(join(dir, 'sub'), 0o755);
      expect(res.status).toBe(500);
    },
  );

  it('4xx for a PUT onto a directory or below a file, and keeps serving', async () => {
    await mkdir(join(dir, 'folder.md'));
    await put('file.md', 'x');
    expect((await put('folder.md', 'x')).status).toBe(400);
    expect((await put('file.md/child.md', 'x')).status).toBe(400);
    expect((await readdir(dir)).filter((n) => n.endsWith('.tmp'))).toEqual([]);
    expect(await listPaths()).toEqual(['file.md']);
  });

  it('413 for an oversized upload', async () => {
    const res = await request(app)
      .put('/api/files/big.bin')
      .set('Authorization', AUTH)
      .send(Buffer.alloc(50 * 1024 * 1024 + 1));
    expect(res.status).toBe(413);
    expect(res.headers['access-control-allow-origin']).toBe('*');
  });

  it('answers CORS preflights without auth and exposes the ETag', async () => {
    const pre = await request(app)
      .options('/api/files/a.md')
      .set('Origin', 'https://localhost')
      .set('Access-Control-Request-Method', 'PUT')
      .set('Access-Control-Request-Headers', 'authorization,if-match');
    expect(pre.status).toBe(204);
    expect(pre.headers['access-control-allow-origin']).toBe('*');
    expect(pre.headers['access-control-allow-methods']).toMatch(/PUT.*DELETE/);
    expect(pre.headers['access-control-allow-headers']).toMatch(/Authorization.*If-Match/);

    const res = await put('a.md', 'x').set('Origin', 'https://localhost');
    expect(res.headers['access-control-allow-origin']).toBe('*');
    expect(res.headers['access-control-expose-headers']).toContain('ETag');
    // Errors must be readable too, or the client mistakes a 401 for being offline.
    const denied = await request(app).get('/api/files').set('Origin', 'https://localhost');
    expect(denied.status).toBe(401);
    expect(denied.headers['access-control-allow-origin']).toBe('*');
  });
});
