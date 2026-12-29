export interface DirEntry {
  name: string;
  /** Vault-relative POSIX path. */
  path: string;
  isDirectory: boolean;
  /** Modification time (epoch ms), if the listing already provides it. */
  mtime?: number;
}

export interface VaultFS {
  readFile(path: string): Promise<string>;
  writeFile(path: string, content: string): Promise<void>;
  /** Renames a file or a directory including its contents. */
  renameFile(from: string, to: string): Promise<void>;
  /**
   * Moves a file or a directory including its contents to another folder, creating the
   * folder if needed. The name stays the same. Throws if the target exists.
   */
  moveFile(from: string, to: string): Promise<void>;
  deleteFile(path: string): Promise<void>;
  listDirectory(path: string): Promise<DirEntry[]>;
  exists(path: string): Promise<boolean>;
  mkdir(path: string): Promise<void>;
  stat(path: string): Promise<{ mtime: Date }>;
  writeBinaryFile(path: string, base64: string): Promise<void>;
  /** Read a binary file and return its contents as base64. */
  readBinaryFile(path: string): Promise<string>;
}
