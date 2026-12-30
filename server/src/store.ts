import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { dirname, join, posix, sep } from 'node:path';
import { computeEtag } from './etag';
import { HttpError } from './errors';
import { META_DIR } from './paths';

export interface FileEntry {
  path: string;
  etag: string;
  mtime: number;
}

export interface ReadResult {
  content: Buffer;
  etag: string;
  mtime: number;
}

interface Sidecar {
  etag: string;
  mtime: number;
}

function isMissing(err: unknown): boolean {
  const code = (err as NodeJS.ErrnoException | null)?.code;
  return code === 'ENOENT' || code === 'ENOTDIR';
}

/** stat() that returns null only when the path does not exist; other errors throw. */
async function statOrNull(abs: string) {
  try {
    return await fs.stat(abs);
  } catch (err) {
    if (isMissing(err)) return null;
    throw err;
  }
}

/**
 * File-backed store for the vault directory. Maintains a `.meta/` tree of
 * ETag sidecars mirroring the vault layout (ADR-0009).
 */
export class FileStore {
  private lock: Promise<unknown> = Promise.resolve();

  constructor(private readonly vaultDir: string) {}

  /** Runs mutations one at a time, so an ETag check and its write cannot interleave. */
  exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.lock.then(fn);
    this.lock = run.catch(() => undefined);
    return run;
  }

  private full(relPath: string): string {
    return join(this.vaultDir, relPath.split('/').join(sep));
  }

  /**
   * Refuses paths that lead through a symbolic link: it may point out of the vault. The list
   * does not contain them either. The vault directory itself may be a link.
   */
  private async refuseLinks(relPath: string): Promise<void> {
    const segments = relPath.split('/');
    for (let depth = 1; depth <= segments.length; depth++) {
      try {
        if ((await fs.lstat(this.full(segments.slice(0, depth).join('/')))).isSymbolicLink()) {
          throw new HttpError(400, 'path contains a symbolic link');
        }
      } catch (err) {
        if (isMissing(err)) return;
        throw err;
      }
    }
  }

  private sidecarPath(relPath: string): string {
    return join(this.vaultDir, META_DIR, `${relPath}.json`.split('/').join(sep));
  }

  private async readSidecar(relPath: string): Promise<Sidecar | null> {
    try {
      const raw = await fs.readFile(this.sidecarPath(relPath), 'utf8');
      return JSON.parse(raw) as Sidecar;
    } catch {
      return null;
    }
  }

  /** Best effort: the sidecar is only a cache, so failing to write it is harmless. */
  private async writeSidecar(relPath: string, meta: Sidecar): Promise<void> {
    try {
      const p = this.sidecarPath(relPath);
      await fs.mkdir(dirname(p), { recursive: true });
      await fs.writeFile(p, JSON.stringify(meta));
    } catch {
      /* ignore */
    }
  }

  private async deleteSidecar(relPath: string): Promise<void> {
    try {
      await fs.unlink(this.sidecarPath(relPath));
    } catch {
      /* ignore */
    }
  }

  /**
   * Returns the current ETag for a file, computing and persisting the sidecar
   * lazily when missing or stale (handles files dropped into the volume out of band).
   */
  async etagFor(relPath: string): Promise<string | null> {
    await this.refuseLinks(relPath);
    const st = await statOrNull(this.full(relPath));
    if (!st?.isFile()) return null;
    const mtime = Math.floor(st.mtimeMs);
    const side = await this.readSidecar(relPath);
    if (side && side.mtime === mtime) return side.etag;
    const content = await fs.readFile(this.full(relPath));
    const etag = computeEtag(content);
    await this.writeSidecar(relPath, { etag, mtime });
    return etag;
  }

  /**
   * Lists every file in the vault (skips `.meta`, dotfiles, `*.tmp`).
   * Throws when a directory cannot be read: clients would take the missing
   * entries for deletions. A single unreadable file is listed with an empty ETag,
   * so it neither looks deleted nor blocks the other files.
   */
  async list(): Promise<FileEntry[]> {
    const out: FileEntry[] = [];
    const walk = async (dirRel: string): Promise<void> => {
      const abs = dirRel ? this.full(dirRel) : this.vaultDir;
      const entries = await fs.readdir(abs, { withFileTypes: true });
      for (const ent of entries) {
        const name = ent.name;
        if (name === META_DIR || name.startsWith('.') || name.endsWith('.tmp')) continue;
        const rel = dirRel ? posix.join(dirRel, name) : name;
        if (ent.isDirectory()) {
          await walk(rel);
        } else if (ent.isFile()) {
          const st = await statOrNull(this.full(rel));
          if (!st) continue; // removed since readdir
          let etag: string | null;
          try {
            etag = await this.etagFor(rel);
          } catch (err) {
            console.error(`cannot read ${rel}:`, err);
            etag = '';
          }
          if (etag == null) continue;
          out.push({ path: rel, etag, mtime: Math.floor(st.mtimeMs) });
        }
      }
    };
    await walk('');
    return out.sort((a, b) => a.path.localeCompare(b.path));
  }

  /** Reads a file's content + metadata, or null if absent. */
  async read(relPath: string): Promise<ReadResult | null> {
    await this.refuseLinks(relPath);
    const st = await statOrNull(this.full(relPath));
    if (!st?.isFile()) return null;
    const content = await fs.readFile(this.full(relPath));
    const mtime = Math.floor(st.mtimeMs);
    const side = await this.readSidecar(relPath);
    // Always hash what is actually sent; clients verify downloads against the ETag.
    const etag = computeEtag(content);
    if (side?.mtime !== mtime || side.etag !== etag) {
      await this.writeSidecar(relPath, { etag, mtime });
    }
    return { content, etag, mtime };
  }

  /** Atomically writes a file (temp + rename) and refreshes its sidecar. */
  async write(relPath: string, content: Buffer): Promise<FileEntry> {
    const target = this.full(relPath);
    // Never create the vault root itself: a missing root means an unmounted volume.
    await fs.access(this.vaultDir);
    await this.refuseLinks(relPath);
    if ((await statOrNull(target))?.isDirectory()) {
      throw new HttpError(400, 'path is a directory');
    }
    try {
      await fs.mkdir(dirname(target), { recursive: true });
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === 'EEXIST' || code === 'ENOTDIR') {
        throw new HttpError(400, 'a parent of the path is a file');
      }
      throw err;
    }
    const tmp = join(dirname(target), `.${randomUUID()}.tmp`);
    try {
      await fs.writeFile(tmp, content);
      await fs.rename(tmp, target);
    } catch (err) {
      await fs.rm(tmp, { force: true });
      throw err;
    }
    const st = await fs.stat(target);
    const mtime = Math.floor(st.mtimeMs);
    const etag = computeEtag(content);
    await this.writeSidecar(relPath, { etag, mtime });
    return { path: relPath, etag, mtime };
  }

  /** Deletes a file and its sidecar. Returns false if the file was absent. */
  async delete(relPath: string): Promise<boolean> {
    await this.refuseLinks(relPath);
    const target = this.full(relPath);
    const existed = (await statOrNull(target))?.isFile() ?? false;
    if (existed) await fs.unlink(target);
    await this.deleteSidecar(relPath);
    return existed;
  }
}
