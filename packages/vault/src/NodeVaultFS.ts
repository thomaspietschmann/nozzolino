import { promises as fs } from 'fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'path';
import { posixJoin } from '@notes-app/common';
import type { VaultFS, DirEntry } from './VaultFS.js';

/** Node.js implementation that takes vault-relative paths and resolves them against vaultRoot. */
export class NodeVaultFS implements VaultFS {
  constructor(private readonly vaultRoot: string) {}

  /** Resolves a vault-relative path; throws when it would leave the vault root. */
  private abs(relPath: string): string {
    if (relPath.includes('\0')) throw new Error('Invalid path: contains NUL');
    const abs = resolve(this.vaultRoot, relPath);
    const rel = relative(resolve(this.vaultRoot), abs);
    if (isAbsolute(relPath) || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
      throw new Error(`Path is outside the vault: ${relPath}`);
    }
    return abs;
  }

  async readFile(path: string): Promise<string> {
    return fs.readFile(this.abs(path), 'utf-8');
  }

  async writeFile(path: string, content: string): Promise<void> {
    const abs = this.abs(path);
    await fs.mkdir(dirname(abs), { recursive: true });
    await fs.writeFile(abs, content, 'utf-8');
  }

  async renameFile(from: string, to: string): Promise<void> {
    const absTo = this.abs(to);
    await fs.mkdir(dirname(absTo), { recursive: true });
    await fs.rename(this.abs(from), absTo);
  }

  async moveFile(from: string, to: string): Promise<void> {
    const absFrom = this.abs(from);
    const absTo = this.abs(to);
    await fs.mkdir(dirname(absTo), { recursive: true });
    if (await this.exists(to)) throw new Error(`EEXIST: ${to}`);
    if (!(await fs.lstat(absFrom)).isFile()) return fs.rename(absFrom, absTo);
    try {
      // Unlike rename, link never replaces a file that appeared in the meantime.
      await fs.link(absFrom, absTo);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'EEXIST') throw err;
      // No hard links on this file system.
      return fs.rename(absFrom, absTo);
    }
    await fs.unlink(absFrom);
  }

  async deleteFile(path: string): Promise<void> {
    await fs.unlink(this.abs(path));
  }

  async listDirectory(path: string): Promise<DirEntry[]> {
    const abs = this.abs(path || '.');
    const entries = await fs.readdir(abs, { withFileTypes: true });
    return entries.map((e) => ({
      name: e.name,
      path: path ? posixJoin(path, e.name) : e.name,
      isDirectory: e.isDirectory(),
    }));
  }

  async exists(path: string): Promise<boolean> {
    const abs = this.abs(path);
    try {
      await fs.access(abs);
      return true;
    } catch {
      return false;
    }
  }

  async mkdir(path: string): Promise<void> {
    await fs.mkdir(this.abs(path), { recursive: true });
  }

  async stat(path: string): Promise<{ mtime: Date }> {
    const s = await fs.stat(this.abs(path));
    return { mtime: s.mtime };
  }

  async writeBinaryFile(path: string, base64: string): Promise<void> {
    const abs = this.abs(path);
    await fs.mkdir(dirname(abs), { recursive: true });
    // Temp file + rename, so an interrupted write never leaves a truncated attachment.
    const tmp = join(dirname(abs), `.${crypto.randomUUID()}.tmp`);
    try {
      await fs.writeFile(tmp, Buffer.from(base64, 'base64'));
      await fs.rename(tmp, abs);
    } catch (err) {
      await fs.rm(tmp, { force: true });
      throw err;
    }
  }

  async readBinaryFile(path: string): Promise<string> {
    const buf = await fs.readFile(this.abs(path));
    return Buffer.from(buf).toString('base64');
  }
}
