import { registerPlugin } from '@capacitor/core';
import type { PluginListenerHandle } from '@capacitor/core';
import type { VaultFS, DirEntry } from '@notes-app/vault';
import type { FolderOverview } from '@notes-app/common';
import type { OpenedFile } from '../bridge/openedFile.js';

// ---------------------------------------------------------------------------
// Native plugin proxy type — mirrors VaultPlugin.kt @PluginMethod signatures
// ---------------------------------------------------------------------------

interface VaultPluginProxy {
  // Lifecycle
  /** Lets the user pick a folder. The open vault stays active until setRoot. */
  pickFolder(): Promise<{ uri: string }>;
  /** Counts the notes of a picked folder without reading them. */
  inspectFolder(options: { uri: string }): Promise<FolderOverview>;
  getSavedFolder(): Promise<{ uri: string | null }>;
  /** Activates a folder and remembers it as the current vault. */
  setRoot(options: { uri: string }): Promise<void>;
  // VaultFS methods
  readFile(options: { path: string }): Promise<{ content: string }>;
  writeFile(options: { path: string; content: string }): Promise<void>;
  renameFile(options: { from: string; to: string }): Promise<void>;
  /** Moves a file or folder to another folder; rejects if the target exists. */
  moveFile(options: { from: string; to: string }): Promise<void>;
  deleteFile(options: { path: string }): Promise<void>;
  listDirectory(options: { path: string }): Promise<{ entries: DirEntry[] }>;
  exists(options: { path: string }): Promise<{ exists: boolean }>;
  mkdir(options: { path: string }): Promise<void>;
  stat(options: { path: string }): Promise<{ mtime: number }>;
  writeBinaryFile(options: { path: string; base64: string }): Promise<void>;
  readBinaryFile(options: { path: string }): Promise<{ base64: string }>;
  /** Opens the file in another app (ACTION_VIEW). */
  openFile(options: { path: string }): Promise<void>;
  /** Lets the user choose any file and keeps read access to it. `uri` is null if cancelled. */
  pickFile(): Promise<{ uri: string | null; name: string }>;
  /** Opens a file from pickFile in another app. */
  openDocument(options: { uri: string }): Promise<void>;
  /** The file another app asked us to open, once. */
  takeOpenedFile(): Promise<{ file: OpenedFile | null }>;
  addListener(event: 'fileOpened', handler: () => void): Promise<PluginListenerHandle>;
  /** Asks where to save, then writes the vault there as a zip. `name` is null if cancelled. */
  exportZip(options: { name: string }): Promise<{ name: string | null }>;
}

export const NativeVaultPlugin = registerPlugin<VaultPluginProxy>('VaultPlugin');

// ---------------------------------------------------------------------------
// CapacitorVaultFS — implements VaultFS by proxying to the native plugin
// ---------------------------------------------------------------------------

/**
 * VaultFS implementation backed by the Android SAF (Storage Access Framework)
 * via the native VaultPlugin Capacitor plugin.
 *
 * All paths are vault-relative POSIX strings (no leading slash).
 * Mirrors the NodeVaultFS + MemoryVaultFS contract precisely.
 */
export class CapacitorVaultFS implements VaultFS {
  private savedUri: string | null = null;

  /**
   * Activate the saved vault URI (if any). Call before vault:open on returning users.
   * If no saved URI exists, the vault remains un-opened and the SAF picker must be used.
   */
  async open(): Promise<void> {
    const { uri } = await NativeVaultPlugin.getSavedFolder();
    if (uri) {
      await NativeVaultPlugin.setRoot({ uri });
      this.savedUri = uri;
    }
  }

  /**
   * Launch the SAF folder picker. The folder becomes the root only when it is opened.
   * Returns the URI string on success, or null if cancelled.
   */
  async pickFolder(): Promise<string | null> {
    try {
      const { uri } = await NativeVaultPlugin.pickFolder();
      return uri;
    } catch {
      return null;
    }
  }

  /** The URI of the currently active vault folder, or null if none opened. */
  getSavedUri(): string | null {
    return this.savedUri;
  }

  /**
   * Whether a vault has been saved (from a previous pickFolder call).
   * Does NOT require open() to have been called.
   */
  async hasSavedVault(): Promise<boolean> {
    const { uri } = await NativeVaultPlugin.getSavedFolder();
    return uri !== null;
  }

  /**
   * Native vaults are never seeded with demo content.
   * Always returns false — callers should not seed real user folders.
   */
   
  async isEmpty(): Promise<boolean> {
    return false;
  }

  // ── VaultFS interface ──────────────────────────────────────────────────────

  async readFile(path: string): Promise<string> {
    const { content } = await NativeVaultPlugin.readFile({ path });
    return content;
  }

  writeFile(path: string, content: string): Promise<void> {
    return NativeVaultPlugin.writeFile({ path, content });
  }

  renameFile(from: string, to: string): Promise<void> {
    return NativeVaultPlugin.renameFile({ from, to });
  }

  moveFile(from: string, to: string): Promise<void> {
    return NativeVaultPlugin.moveFile({ from, to });
  }

  deleteFile(path: string): Promise<void> {
    return NativeVaultPlugin.deleteFile({ path });
  }

  async listDirectory(path: string): Promise<DirEntry[]> {
    const { entries } = await NativeVaultPlugin.listDirectory({ path });
    return entries;
  }

  async exists(path: string): Promise<boolean> {
    const { exists } = await NativeVaultPlugin.exists({ path });
    return exists;
  }

  mkdir(path: string): Promise<void> {
    return NativeVaultPlugin.mkdir({ path });
  }

  async stat(path: string): Promise<{ mtime: Date }> {
    const { mtime } = await NativeVaultPlugin.stat({ path });
    return { mtime: new Date(mtime) };
  }

  writeBinaryFile(path: string, base64: string): Promise<void> {
    return NativeVaultPlugin.writeBinaryFile({ path, base64 });
  }

  async readBinaryFile(path: string): Promise<string> {
    const { base64 } = await NativeVaultPlugin.readBinaryFile({ path });
    return base64;
  }
}
