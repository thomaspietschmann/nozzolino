/** Path and filename helpers that keep an import from clashing with existing files. */
import { posixJoin } from '@notes-app/common';
import type { VaultFS } from '@notes-app/vault';

/** `decodeURIComponent` that returns the input when a percent sequence is malformed. */
export function safeDecode(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

/** Comparison key: treat names differing only in case or Unicode form as the same file. */
export function pathKey(path: string): string {
  return path.normalize('NFC').toLowerCase();
}

/** Note filename (without `.md`) for a title; also the target of wikilinks to it. */
export function sanitizeStem(title: string): string {
  const stem = title
    .replace(/[/\\:*?"<>|[\]]/g, '-')
    .replace(/^\.+/, '')
    .trim();
  return stem || 'Untitled';
}

/** Return `stem + ext`, or the first `stem N + ext` that `isTaken` rejects no more. */
export function freeName(stem: string, ext: string, isTaken: (name: string) => boolean): string {
  let name = `${stem}${ext}`;
  for (let n = 2; isTaken(name); n++) name = `${stem} ${n}${ext}`;
  return name;
}

/** Collapse `.` and `..` segments. Returns null if the path leaves its root. */
export function normalizeRelative(path: string): string | null {
  if (path.startsWith('/')) return null;
  const parts: string[] = [];
  for (const part of path.split('/')) {
    if (part === '' || part === '.') continue;
    if (part !== '..') parts.push(part);
    else if (parts.pop() === undefined) return null;
  }
  return parts.length > 0 ? parts.join('/') : null;
}

/** Percent-encode the characters that would break a Markdown link destination. */
export function encodeLinkDestination(path: string): string {
  return path.replace(
    /[ ()%#?<>]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')}`
  );
}

/** All visible files and folders of the vault, as vault-relative paths. */
export async function listVaultPaths(vaultFS: VaultFS, dir = ''): Promise<string[]> {
  const paths: string[] = [];
  for (const entry of await vaultFS.listDirectory(dir)) {
    if (entry.name.startsWith('.')) continue;
    const path = posixJoin(dir, entry.name);
    paths.push(path);
    if (entry.isDirectory) paths.push(...(await listVaultPaths(vaultFS, path)));
  }
  return paths;
}
