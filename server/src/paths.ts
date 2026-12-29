import { posix, sep } from 'node:path';

/** Reserved directory holding ETag sidecars; never exposed via the API. */
export const META_DIR = '.meta';

/**
 * Validates and normalises a vault-relative path coming from the API.
 * Expects an already percent-decoded path: Express decodes route params once,
 * and decoding again would corrupt names such as `100% done.md` or `a%2Fb.md`.
 * Rejects absolute paths, traversal (`..`), NUL, and anything under `.meta`.
 * Returns a clean POSIX relative path, or null if invalid.
 */
export function sanitizeRelPath(raw: string): string | null {
  if (!raw || raw.includes('\0')) return null;
  // Normalise separators to POSIX.
  const unixed = raw.split(sep).join('/');
  if (unixed.startsWith('/') || unixed.endsWith('/')) return null;
  const normalized = posix.normalize(unixed);
  if (
    normalized === '.' ||
    normalized.startsWith('../') ||
    normalized === '..' ||
    normalized.includes('/../') ||
    normalized.endsWith('/..')
  ) {
    return null;
  }
  if (normalized.startsWith('/')) return null;
  const first = normalized.split('/')[0];
  if (first?.toLowerCase() === META_DIR) return null;
  return normalized;
}
