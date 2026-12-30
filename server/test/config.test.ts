import { describe, it, expect } from 'vitest';
import { loadConfig } from '../src/config';

describe('loadConfig', () => {
  it.each([undefined, '', '   ', 'changeme', 'x', 'a'.repeat(31)])('rejects SYNC_TOKEN=%j', (token) => {
    expect(() => loadConfig({ SYNC_TOKEN: token })).toThrow(/SYNC_TOKEN/);
  });

  it('accepts a real token and applies the other defaults', () => {
    const token = 'a'.repeat(32);
    expect(loadConfig({ SYNC_TOKEN: token })).toEqual({
      vaultDir: '/data',
      syncToken: token,
      port: 8080,
    });
  });
});
