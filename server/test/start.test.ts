import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { chmod, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.resetModules();
});

it('exits with an error if the port is taken', async () => {
  const other = createServer().listen(0);
  await once(other, 'listening');
  const { port } = other.address() as AddressInfo;
  vi.stubEnv('PORT', String(port));
  vi.stubEnv('VAULT_DIR', tmpdir());
  vi.stubEnv('SYNC_TOKEN', 'secret'.repeat(6));
  vi.spyOn(console, 'log').mockImplementation(() => {});
  const error = vi.spyOn(console, 'error').mockImplementation(() => {});
  const exit = vi.spyOn(process, 'exit').mockImplementation((() => {}) as never);
  await import('../src/index');
  await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(1));
  expect(error).toHaveBeenCalledWith(expect.stringContaining('EADDRINUSE'));
  other.close();
});

// Root may write everywhere.
it.skipIf(process.getuid?.() === 0)('exits with a hint if it cannot write to the vault', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'srv-readonly-'));
  await chmod(dir, 0o500);
  vi.stubEnv('VAULT_DIR', dir);
  vi.stubEnv('SYNC_TOKEN', 'secret'.repeat(6));
  const error = vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(process, 'exit').mockImplementation(() => {
    throw new Error('exit');
  });
  await expect(import('../src/index')).rejects.toThrow('exit');
  expect(error).toHaveBeenCalledWith(expect.stringContaining('no write access'));
  await rm(dir, { recursive: true });
});
