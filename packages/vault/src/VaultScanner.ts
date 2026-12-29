import { SYNCTHING_CONFLICT_INFIX } from '@notes-app/common';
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
    } else if (entry.name.endsWith('.md') && !entry.name.includes(SYNCTHING_CONFLICT_INFIX)) {
      results.push(entry);
    }
  }
}
