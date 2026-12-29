import { posixDirname } from './posixPath.js';

/** Where a Markdown link or image destination points, seen from the note that contains it. */
export type LinkTarget =
  /** http, https or mailto URL. */
  | { kind: 'external'; url: string }
  /** Vault-relative POSIX path of a file inside the vault. */
  | { kind: 'vault'; path: string }
  /** File outside the vault: an absolute path, or a vault-relative path starting with `../`. */
  | { kind: 'outside'; path: string }
  /** Unsupported scheme, in-page anchor or empty destination. */
  | { kind: 'blocked' };

/**
 * Percent-encodes the characters that would end or break a Markdown link
 * destination. Everything else (e.g. umlauts) stays readable.
 */
export function encodeLinkPath(path: string): string {
  return path.replace(/[\s%#?()<>\\"]/g, (c) =>
    c === '(' ? '%28' : c === ')' ? '%29' : encodeURIComponent(c),
  );
}

/** Inverse of encodeLinkPath; also drops a query or fragment. Tolerates malformed escapes. */
export function decodeLinkPath(href: string): string {
  const path = href.replace(/[?#].*$/s, '');
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
}

/** Resolves a link destination against the folder of the note that contains it. */
export function resolveLinkTarget(notePath: string, href: string): LinkTarget {
  const trimmed = href.trim();
  if (/^(https?|mailto):/i.test(trimmed)) return { kind: 'external', url: trimmed };

  if (/^file:/i.test(trimmed)) {
    const local = /^file:(?:\/\/(?:localhost)?)?(\/[^/].*)$/i.exec(trimmed);
    if (!local) return { kind: 'blocked' };
    return { kind: 'outside', path: decodeLinkPath(local[1]!).replace(/^\/(?=[a-z]:)/i, '') };
  }
  if (/^[a-z]:[\\/]/i.test(trimmed)) return { kind: 'outside', path: decodeLinkPath(trimmed) };
  if (/^[a-z][a-z0-9+.-]*:/i.test(trimmed) || /^[\\/]{2}/.test(trimmed)) return { kind: 'blocked' };

  const path = decodeLinkPath(trimmed);
  if (!path || path.includes('\0')) return { kind: 'blocked' };
  if (path.startsWith('/')) return { kind: 'outside', path };

  const dir = posixDirname(notePath);
  const segments: string[] = dir === '.' ? [] : dir.split('/');
  let ups = 0;
  // Backslashes count as separators too, so `..\` cannot slip past the check on Windows.
  for (const segment of path.split(/[\\/]/)) {
    if (segment === '' || segment === '.') continue;
    if (segment !== '..') segments.push(segment);
    else if (segments.length > 0) segments.pop();
    else ups += 1;
  }
  if (ups > 0) return { kind: 'outside', path: '../'.repeat(ups) + segments.join('/') };
  if (segments.length === 0) return { kind: 'blocked' };
  return { kind: 'vault', path: segments.join('/') };
}

/**
 * Passes every inline and reference link destination to `rewrite` and replaces
 * it with the returned value. Returning null keeps the destination untouched.
 */
export function rewriteLinkDestinations(
  markdown: string,
  rewrite: (href: string) => string | null,
): string {
  return markdown.replace(
    /(\]\(\s*|^ {0,3}\[[^\]\n]+\]:[ \t]*)(<[^<>\n]*>|(?:[^\s()<>]|\([^\s()]*\))+)/gm,
    (match, prefix: string, dest: string) => {
      const angled = dest.startsWith('<');
      const next = rewrite(angled ? dest.slice(1, -1) : dest);
      return next === null ? match : prefix + next;
    },
  );
}
