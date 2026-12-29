import { describe, it, expect } from 'vitest';
import { loadConfig } from '../src/config';

describe('loadConfig', () => {
  it.each([undefined, '', '   ', 'changeme'])('rejects SYNC_TOKEN=%j', (token) => {
    expect(() => loadConfig({ SYNC_TOKEN: token })).toThrow(/SYNC_TOKEN/);
  });

  it('accepts a real token and applies the other defaults', () => {
    expect(loadConfig({ SYNC_TOKEN: 'secret' })).toEqual({
      vaultDir: '/data',
      syncToken: 'secret',
      port: 8080,
    });
  });
});
