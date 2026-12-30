import type { OpenFileRequest } from '@notes-app/common';
import { base64ToBytes } from '@notes-app/common';
import { isConflictFile, primaryPathForConflict } from '@notes-app/sync';
import { isIgnoredName } from '@notes-app/vault';
import type { VaultFS } from '@notes-app/vault';
import { likelyPathInFolder, pathInFolder } from './safUri.js';

/** A file another app asked us to open; mirrors takeOpenedFile of VaultPlugin.kt. */
export interface OpenedFile {
  uri: string;
  name: string;
  base64: string;
}

export interface OpenVault {
  uri: string;
  fs: VaultFS;
}

/** Text of the file; null if it is not UTF-8. */
export function textOf(file: OpenedFile): string | null {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(base64ToBytes(file.base64));
  } catch {
    return null;
  }
}

export const titleOf = (file: OpenedFile): string => file.name.replace(/\.(md|markdown|mkd|txt)$/i, '');

const isNotePath = (path: string | null): path is string =>
  path !== null && path.endsWith('.md') && !path.split('/').some(isIgnoredName);

/**
 * Decides what to do with the file: show it in the vault it belongs to, or offer a copy.
 * Android gives access to this one file only, so its folder cannot be opened as a vault.
 */
export async function resolveOpenedFile(
  file: OpenedFile,
  current: OpenVault | null,
  knownVaults: string[],
): Promise<OpenFileRequest> {
  const text = textOf(file);
  if (text === null) {
    return { kind: 'rejected', file: file.name, reason: 'It is not a text file.' };
  }

  for (const vaultPath of current ? [current.uri, ...knownVaults] : knownVaults) {
    const path = pathInFolder(vaultPath, file.uri);
    // A conflict copy is shown through its note, which offers to resolve it.
    const notePath = path && isConflictFile(file.name) ? primaryPathForConflict(path) : path;
    if (isNotePath(notePath)) {
      return { kind: 'note', vaultPath, relativePath: notePath, needsConfirm: false };
    }
  }

  const guess = current && likelyPathInFolder(current.uri, file.uri);
  if (current && isNotePath(guess)) {
    const same = await current.fs.readFile(guess).then((found) => found === text, () => false);
    if (same) return { kind: 'note', vaultPath: current.uri, relativePath: guess, needsConfirm: false };
  }

  if (!current) {
    const reason = 'Open a vault first. Then the app can copy the file into it.';
    return { kind: 'rejected', file: file.name, reason };
  }
  return { kind: 'copy', file: file.name };
}
