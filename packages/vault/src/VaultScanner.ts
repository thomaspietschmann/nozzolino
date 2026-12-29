import { SYNCTHING_CONFLICT_INFIX } from '@notes-app/common';
import type { FolderOverview } from '@notes-app/common';
import type { DirEntry, VaultFS } from './VaultFS.js';

const IGNORED_DIRS = new Set([
  '.git',
  '.obsidian',
  'node_modules',
  '.DS_Store',
  '.trash',
]);

/** True for files and folders that are never part of the vault. */
export function isIgnoredName(name: string): boolean {
  return name.startsWith('.') || IGNORED_DIRS.has(name);
}

/** Recursively scans the vault and returns all vault-relative .md file paths. */
export async function scanVault(vaultFS: VaultFS): Promise<string[]> {
  const results: DirEntry[] = [];
  await walk(vaultFS, '', results, false);
  return results.map((entry) => entry.path);
}

/**
 * Like scanVault, but returns the directory entries and rejects if any folder cannot be
 * listed, so that callers can tell a deleted note from an unreadable folder.
 */
export async function scanVaultEntries(vaultFS: VaultFS): Promise<DirEntry[]> {
  const results: DirEntry[] = [];
  await walk(vaultFS, '', results, true);
  return results;
}

/** Counts the notes of a folder without reading them. Gives up after `timeLimitMs`. */
export async function inspectFolder(vaultFS: VaultFS, timeLimitMs = 3000): Promise<FolderOverview> {
  const deadline = Date.now() + timeLimitMs;
  const overview: FolderOverview = { noteCount: 0, isEmpty: true, complete: true };
  const pending = [''];
  for (let dir = pending.pop(); dir !== undefined; dir = pending.pop()) {
    if (Date.now() >= deadline) return { ...overview, complete: false };
    let entries: DirEntry[];
    try {
      entries = await vaultFS.listDirectory(dir);
    } catch (err) {
      if (dir === '') throw err;
      continue; // not readable, so its notes would not be indexed either
    }
    for (const entry of entries) {
      if (isIgnoredName(entry.name)) continue;
      overview.isEmpty = false;
      if (entry.isDirectory) pending.push(entry.path);
      else if (isNote(entry.name)) overview.noteCount++;
    }
  }
  return overview;
}

/**
 * Folders without any file in them or below. The other ones either follow from the paths
 * of their notes or hold only attachments.
 */
export async function listEmptyFolders(vaultFS: VaultFS): Promise<string[]> {
  const empty: string[] = [];
  /** Returns whether there is a file in or below the folder. */
  const visit = async (dir: string): Promise<boolean> => {
    let entries: DirEntry[];
    try {
      entries = await vaultFS.listDirectory(dir);
    } catch {
      return true;
    }
    let hasFiles = false;
    for (const entry of entries) {
      if (isIgnoredName(entry.name)) continue;
      if (!entry.isDirectory || (await visit(entry.path))) hasFiles = true;
    }
    if (!hasFiles && dir !== '') empty.push(dir);
    return hasFiles;
  };
  await visit('');
  return empty.sort();
}

const isNote = (name: string) => name.endsWith('.md') && !name.includes(SYNCTHING_CONFLICT_INFIX);

async function walk(
  vaultFS: VaultFS,
  dir: string,
  results: DirEntry[],
  strict: boolean,
): Promise<void> {
  let entries;
  try {
    entries = await vaultFS.listDirectory(dir);
  } catch (err) {
    if (strict) throw err;
    return;
  }

  for (const entry of entries) {
    if (isIgnoredName(entry.name)) continue;
    if (entry.isDirectory) {
      await walk(vaultFS, entry.path, results, strict);
    } else if (isNote(entry.name)) {
      results.push(entry);
    }
  }
}
