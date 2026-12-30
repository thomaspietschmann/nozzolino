import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import { SyncClient, SyncError } from './SyncClient.js';

function jsonResponse(body: unknown, init?: ResponseInit): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
    ...init,
  });
}

describe('SyncClient', () => {
  it('sends the bearer token on authed requests', async () => {
    let seen: RequestInit | undefined;
    const client = new SyncClient('https://h:8080', 'tok', async (_url, init) => {
      seen = init;
      return jsonResponse([]);
    });
    await client.listFiles();
    expect((seen?.headers as Record<string, string>).Authorization).toBe('Bearer tok');
  });

  it('does not require auth headers for health', async () => {
    const client = new SyncClient('https://h:8080/', 'tok', async (url) => {
      expect(url).toBe('https://h:8080/api/health');
      return jsonResponse({ ok: true, version: '1' });
    });
    const res = await client.health();
    expect(res.ok).toBe(true);
  });

  it.each([
    [401, 'rejected the token'],
    [403, 'rejected the token'],
    [502, '502'],
  ])('test() fails if the files answer with %i although the server is healthy', async (status, message) => {
    const client = new SyncClient('https://h', 'tok', async (url) =>
      url.endsWith('/api/health') ? jsonResponse({ ok: true, version: '1' }) : new Response('', { status }),
    );
    await expect(client.test()).rejects.toThrow(message);
  });

  it('test() succeeds with the right token and refuses another web server', async () => {
    let body: unknown = { ok: true, version: '1' };
    const client = new SyncClient('https://h', 'tok', async (url, init) => {
      if (url.endsWith('/api/health')) return jsonResponse(body);
      const { Authorization } = init?.headers as Record<string, string>;
      return new Response('', { status: Authorization === 'Bearer tok' ? 404 : 401 });
    });
    expect(await client.test()).toEqual(body);
    body = { status: 'up' };
    await expect(client.test()).rejects.toThrow('not a notes-app sync server');
  });

  it('encodes path segments but keeps slashes', async () => {
    let calledUrl = '';
    const client = new SyncClient('https://h', 'tok', async (url) => {
      calledUrl = url;
      return new Response('content', { status: 200, headers: { ETag: 'abc' } });
    });
    const res = await client.getFile('projects/my note.md');
    expect(calledUrl).toBe('https://h/api/files/projects/my%20note.md');
    expect(res.content).toBe('content');
    expect(res.etag).toBe('abc');
  });

  it('sends If-Match on putFile and returns the new etag', async () => {
    let seen: RequestInit | undefined;
    const client = new SyncClient('https://h', 'tok', async (_url, init) => {
      seen = init;
      return jsonResponse({ path: 'a.md', etag: 'newetag' });
    });
    const res = await client.putFile('a.md', 'body', 'oldetag');
    expect((seen?.headers as Record<string, string>)['If-Match']).toBe('oldetag');
    expect(res).toEqual({ ok: true, etag: 'newetag' });
  });

  it('returns conflict payload on 409', async () => {
    const client = new SyncClient('https://h', 'tok', async () => {
      return new Response('server wins', { status: 409, headers: { ETag: 'srvtag' } });
    });
    const res = await client.putFile('a.md', 'mine', 'stale');
    expect(res).toEqual({
      ok: false,
      conflict: true,
      serverContent: 'server wins',
      etag: 'srvtag',
    });
  });

  it('throws SyncError with status on a server error', async () => {
    const client = new SyncClient('https://h', 'tok', async () => new Response('', { status: 500 }));
    await expect(client.listFiles()).rejects.toBeInstanceOf(SyncError);
  });

  it('treats a 404 delete as success (idempotent)', async () => {
    const client = new SyncClient('https://h', 'tok', async () => new Response('', { status: 404 }));
    await expect(client.deleteFile('gone.md')).resolves.toBeUndefined();
  });

  it('only creates when no etag is given', async () => {
    let seen: RequestInit | undefined;
    const client = new SyncClient('https://h', 'tok', async (_url, init) => {
      seen = init;
      return jsonResponse({ path: 'a.md', etag: 'e' });
    });
    await client.putFile('a.md', 'body');
    expect((seen?.headers as Record<string, string>)['If-None-Match']).toBe('*');
  });

  it('throws a 409 SyncError when a delete is rejected', async () => {
    const client = new SyncClient('https://h', 'tok', async () => new Response('', { status: 409 }));
    await expect(client.deleteFile('a.md', 'stale')).rejects.toMatchObject({ status: 409 });
  });

  it('wraps network failures in a SyncError without status', async () => {
    const client = new SyncClient('https://h', 'tok', async () => {
      throw new TypeError('fetch failed');
    });
    const err = await client.getFile('a.md').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SyncError);
    expect((err as SyncError).status).toBeUndefined();
  });

  it.each([{ error: 'x' }, null, [{ path: 'a.md' }]])('rejects the file list %j', async (body) => {
    const client = new SyncClient('https://h', 'tok', async () => jsonResponse(body));
    await expect(client.listFiles()).rejects.toBeInstanceOf(SyncError);
  });

  it('keeps a BOM and unwraps etags rewritten by a proxy', async () => {
    const client = new SyncClient(
      'https://h',
      'tok',
      async () => new Response('\uFEFFtext', { headers: { ETag: 'W/"abc"' } }),
    );
    expect(await client.getFile('a.md')).toEqual({ content: '\uFEFFtext', etag: 'abc' });
  });
});

describe('SyncClient timeouts', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  const never = new Promise<never>(() => {});
  /** 'pending' or the error message after `ms`. */
  const stateAfter = async (request: Promise<unknown>, ms: number): Promise<string> => {
    let state = 'pending';
    request.then(
      () => (state = 'done'),
      (err: unknown) => (state = (err as Error).message),
    );
    await vi.advanceTimersByTimeAsync(ms);
    return state;
  };

  it('gives up on a server that never answers, without an HTTP status', async () => {
    let signal: AbortSignal | null | undefined;
    const client = new SyncClient('https://h', 'tok', (_url, init) => {
      signal = init?.signal;
      return never;
    });
    const list = client.listFiles();
    expect(await stateAfter(list, 60_000)).toBe('Request timed out');
    expect(signal?.aborted).toBe(true);
    await expect(list).rejects.toMatchObject({ name: 'SyncError', status: undefined });
  });

  it('gives up on a response body that stalls', async () => {
    const stalled = new Response(new ReadableStream(), { headers: { 'Content-Length': '10' } });
    const client = new SyncClient('https://h', 'tok', async () => stalled);
    expect(await stateAfter(client.getFile('a.md'), 61_000)).toBe('Request timed out');
  });

  it('gives large attachments more time', async () => {
    const client = new SyncClient('https://h', 'tok', () => never);
    const upload = client.putBinary('big.bin', new Uint8Array(20_000_000));
    expect(await stateAfter(upload, 400_000)).toBe('pending');
    expect(await stateAfter(upload, 60_000)).toBe('Request timed out');
  });

  it('abort() cancels running requests at once', async () => {
    const client = new SyncClient('https://h', 'tok', () => never);
    const list = client.listFiles();
    client.abort();
    expect(await stateAfter(list, 0)).toBe('Request cancelled');
  });
});
