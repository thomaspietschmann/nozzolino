import type { VaultFS, DirEntry } from './VaultFS.js';

/** Map-backed VaultFS implementation for use in unit tests. No Node.js dependencies. */
export class MemoryVaultFS implements VaultFS {
  private text = new Map<string, string>();
  private binary = new Map<string, string>(); // path → base64
  private mtimes = new Map<string, Date>();
  /** Folders created with mkdir; all others follow from the file paths. */
  private dirs = new Set<string>();

  seed(path: string, content: string, mtime?: Date): void {
    this.text.set(path, content);
    this.mtimes.set(path, mtime ?? new Date());
  }

  async readFile(path: string): Promise<string> {
    if (!this.text.has(path)) throw new Error(`ENOENT: ${path}`);
    return this.text.get(path)!;
  }

  async writeFile(path: string, content: string): Promise<void> {
    this.text.set(path, content);
    this.mtimes.set(path, new Date());
  }

  async renameFile(from: string, to: string): Promise<void> {
    let found = false;
    // `from` is a file or, as directories are implicit, a path prefix.
    for (const files of [this.text, this.binary]) {
      for (const [path, content] of [...files]) {
        if (path !== from && !path.startsWith(`${from}/`)) continue;
        const target = to + path.slice(from.length);
        files.delete(path);
        files.set(target, content);
        this.mtimes.set(target, this.mtimes.get(path) ?? new Date());
        this.mtimes.delete(path);
        found = true;
      }
    }
    if (!found) throw new Error(`ENOENT: ${from}`);
  }

  async moveFile(from: string, to: string): Promise<void> {
    const taken = [...this.text.keys(), ...this.binary.keys()];
    if (taken.some((path) => path === to || path.startsWith(`${to}/`))) {
      throw new Error(`EEXIST: ${to}`);
    }
    await this.renameFile(from, to);
  }

  async deleteFile(path: string): Promise<void> {
    this.text.delete(path);
    this.binary.delete(path);
    this.mtimes.delete(path);
  }

  async listDirectory(path: string): Promise<DirEntry[]> {
    const prefix = path && path !== '.' ? `${path}/` : '';
    const seen = new Set<string>();
    const entries: DirEntry[] = [];

    for (const key of [...this.text.keys(), ...this.binary.keys()]) {
      if (!key.startsWith(prefix)) continue;
      const rest = key.slice(prefix.length);
      const i = rest.indexOf('/');
      if (i < 0) {
        if (!seen.has(rest)) {
          seen.add(rest);
          entries.push({ name: rest, path: prefix + rest, isDirectory: false });
        }
      } else {
        const dirName = rest.slice(0, i);
        if (!seen.has(dirName)) {
          seen.add(dirName);
          entries.push({ name: dirName, path: prefix + dirName, isDirectory: true });
        }
      }
    }
    for (const dir of this.dirs) {
      const name = dir.startsWith(prefix) ? dir.slice(prefix.length).split('/')[0]! : '';
      if (!name || seen.has(name)) continue;
      seen.add(name);
      entries.push({ name, path: prefix + name, isDirectory: true });
    }
    return entries;
  }

  async exists(path: string): Promise<boolean> {
    return this.text.has(path) || this.binary.has(path);
  }

  async mkdir(path: string): Promise<void> {
    this.dirs.add(path);
  }

  async stat(path: string): Promise<{ mtime: Date }> {
    if (!this.text.has(path) && !this.binary.has(path)) {
      throw new Error(`ENOENT: ${path}`);
    }
    return { mtime: this.mtimes.get(path) ?? new Date() };
  }

  async writeBinaryFile(path: string, base64: string): Promise<void> {
    this.binary.set(path, base64);
    this.mtimes.set(path, new Date());
  }

  async readBinaryFile(path: string): Promise<string> {
    if (!this.binary.has(path)) throw new Error(`ENOENT: ${path}`);
    return this.binary.get(path)!;
  }

  getTextFiles(): Map<string, string> {
    return new Map(this.text);
  }

  getBinaryFiles(): Map<string, string> {
    return new Map(this.binary);
  }
}
