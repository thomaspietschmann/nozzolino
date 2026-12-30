import { describe, it, expect } from 'vitest';
import request from 'supertest';
import { buildApp } from '../src/app';

describe('GET /api/health', () => {
  const app = buildApp({ vaultDir: '/tmp/does-not-matter', syncToken: 'secret' });

  it('returns ok + version without auth', async () => {
    const res = await request(app).get('/api/health');
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
    expect(typeof res.body.version).toBe('string');
  });

  it('proves that it knows the token', async () => {
    const challenge = '0123456789abcdef0123456789abcdef';
    const { body } = await request(app).get(`/api/health?challenge=${challenge}`);
    // The same value as in serverProof.test.ts and HttpServerApiTest.kt.
    expect(body.proof).toBe('e1599fca19e26710d1675d55606568918da0d5725822e10af5c251cd970f1d58');
  });

  it.each(['', '?challenge=abc', '?challenge[]=0123456789abcdef0123456789abcdef'])(
    'gives no proof for %j',
    async (query) => {
      const { body } = await request(app).get(`/api/health${query}`);
      expect(body).toEqual({ ok: true, version: expect.any(String) });
    },
  );

  it('does not name its framework', async () => {
    expect((await request(app).get('/api/health')).headers).not.toHaveProperty('x-powered-by');
  });
});
