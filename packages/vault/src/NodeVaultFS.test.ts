import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NodeVaultFS } from './NodeVaultFS.js';

describe('NodeVaultFS', () => {
  let base: string;
  let root: string;
  let fs: NodeVaultFS;

  beforeEach(async () => {
    base = await mkdtemp(join(tmpdir(), 'vaultfs-'));
    root = join(base, 'vault');
    await mkdir(root);
    await writeFile(join(base, 'outside.md'), 'outside');
    await writeFile(join(root, 'in.md'), 'inside');
    fs = new NodeVaultFS(root);
  });
  afterEach(async () => {
    await rm(base, { recursive: true, force: true });
  });

  it.each(['../outside.md', 'sub/../../outside.md', '/etc/passwd', 'a\0.md', '..'])(
    'rejects %j for every operation',
    async (bad) => {
      const ops = [
        () => fs.readFile(bad),
        () => fs.writeFile(bad, 'x'),
        () => fs.deleteFile(bad),
        () => fs.renameFile('in.md', bad),
        () => fs.renameFile(bad, 'in.md'),
        () => fs.readBinaryFile(bad),
        () => fs.writeBinaryFile(bad, 'eA=='),
        () => fs.mkdir(bad),
        () => fs.stat(bad),
        () => fs.exists(bad),
        () => fs.listDirectory(bad),
      ];
      for (const op of ops) await expect(op()).rejects.toThrow(/outside the vault|NUL/);
      expect(await readFile(join(base, 'outside.md'), 'utf8')).toBe('outside');
      expect(await readdir(base)).toEqual(['outside.md', 'vault']);
      expect(await fs.readFile('in.md')).toBe('inside');
    },
  );

  it('still accepts names that merely start with dots', async () => {
    await fs.writeFile('..notes/...and more.md', 'ok');
    expect(await fs.readFile('..notes/...and more.md')).toBe('ok');
  });

  it('writes binaries through a temp file and leaves none behind', async () => {
    await fs.writeBinaryFile('files/a.bin', Buffer.from([0, 255, 1]).toString('base64'));
    expect(await readdir(join(root, 'files'))).toEqual(['a.bin']);
    expect([...(await readFile(join(root, 'files', 'a.bin')))]).toEqual([0, 255, 1]);
    // Renaming onto a directory fails; the temp file must be cleaned up.
    await mkdir(join(root, 'dir.bin'));
    await expect(fs.writeBinaryFile('dir.bin', 'eA==')).rejects.toThrow();
    expect((await readdir(root)).filter((n) => n.endsWith('.tmp'))).toEqual([]);
  });
});
