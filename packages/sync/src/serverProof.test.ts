import { createServer } from 'node:http';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SyncClient } from './SyncClient.js';
import { needsProof, serverProof } from './serverProof.js';

afterEach(() => void vi.useRealTimers());

it('is needed for plain HTTP to other computers only', () => {
  for (const url of ['http://192.168.1.10:8080', 'HTTP://nas.lan', 'http://notes.example', 'http://127.0.0.1.example']) {
    expect(needsProof(url), url).toBe(true);
  }
  for (const url of ['https://notes.example', 'http://localhost:8080', 'http://127.0.0.1:1', 'http://[::1]']) {
    expect(needsProof(url), url).toBe(false);
  }
});

it('is the value that the server and the native Android client compute', async () => {
  // Also in server/test/health.test.ts and HttpServerApiTest.kt.
  const proof = 'e1599fca19e26710d1675d55606568918da0d5725822e10af5c251cd970f1d58';
  expect(await serverProof('secret', '0123456789abcdef0123456789abcdef')).toBe(proof);
  expect(await serverProof(' secret\n', '0123456789abcdef0123456789abcdef')).toBe(proof);
});

describe('SyncClient over plain HTTP', () => {
  /** A server at the address of the user's; `token` undefined: it is somebody else's. */
  const connect = (token?: string) => {
    const server = { token, sent: [] as string[] };
    const client = new SyncClient('http://192.168.1.10', 'secret', async (url, init) => {
      const headers = (init?.headers ?? {}) as Record<string, string>;
      if (headers['Authorization']) server.sent.push(headers['Authorization']);
      if (!url.includes('/api/health')) return Response.json([]);
      const challenge = new URL(url).searchParams.get('challenge')!;
      const proof = server.token && (await serverProof(server.token, challenge));
      return Response.json({ ok: true, version: '1', proof });
    });
    return { client, server };
  };

  it('sends the token to the right server', async () => {
    const { client, server } = connect('secret');
    await expect(client.listFiles()).resolves.toEqual([]);
    expect(server.sent).toEqual(['Bearer secret']);
  });

  it.each([
    [undefined, 'in the current network'],
    ['other', 'another token'],
  ])('never sends it to a server that knows %j', async (token, message) => {
    const { client, server } = connect(token);
    await expect(client.listFiles()).rejects.toThrow(message);
    await expect(client.putFile('a.md', 'text')).rejects.toThrow(message);
    await expect(client.deleteFile('a.md')).rejects.toThrow(message);
    await expect(client.test()).rejects.toThrow(message);
    expect(server.sent).toEqual([]);
  });

  it('does not accept a proof that a redirect fetched from the right server', async () => {
    const sent: unknown[] = [];
    const right = createServer(async (req, res) => {
      const challenge = new URL(req.url!, 'http://x').searchParams.get('challenge')!;
      res.end(JSON.stringify({ ok: true, version: '1', proof: await serverProof('secret', challenge) }));
    });
    const other = createServer((req, res) => {
      sent.push(req.headers.authorization);
      if (!req.url!.startsWith('/api/health')) return void res.end('[]');
      res.writeHead(302, { Location: `${address(right)}${req.url}` }).end();
    });
    const address = (server: Server) => `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    for (const server of [right, other]) await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    try {
      const client = new SyncClient('http://192.168.1.10', 'secret', (url, init) =>
        fetch(url.replace('http://192.168.1.10', address(other)), init),
      );
      await expect(client.listFiles()).rejects.toThrow('redirects to another address');
      expect(sent).toEqual([undefined]);
    } finally {
      for (const server of [right, other]) server.close();
    }
  });

  it('asks again later, when the device may be in another network', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const { client, server } = connect('secret');
    await client.listFiles();
    server.token = undefined;
    vi.setSystemTime(Date.now() + 60_000);
    await expect(client.listFiles()).rejects.toThrow('in the current network');
    expect(server.sent).toHaveLength(1);
  });
});
