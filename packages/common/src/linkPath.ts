import { posixBasename, posixDirname } from './posixPath.js';
import { replaceWikiLinkTarget } from './wikilinks.js';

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

/** Folder next to a note that holds its attachments (ADR-0005). */
export function attachmentDir(notePath: string): string {
  return notePath.replace(/\.md$/, '');
}

/** Path of a vault file as seen from the folder of a note. */
export function relativeTo(notePath: string, target: string): string {
  const dir = posixDirname(notePath);
  const from = dir === '.' ? [] : dir.split('/');
  const to = target.split('/');
  while (from.length > 0 && to.length > 1 && from[0] === to[0]) {
    from.shift();
    to.shift();
  }
  return '../'.repeat(from.length) + to.join('/');
}

/** Points the links of the note at `notePath` into `oldDir` to `newDir` instead. */
export function relinkMovedFolder(
  content: string,
  notePath: string,
  oldDir: string,
  newDir: string,
): string {
  const movedLink = (path: string) =>
    encodeLinkPath(relativeTo(notePath, newDir + path.slice(oldDir.length)));
  return (
    rewriteLinkDestinations(content, (href) => {
      // Like readImage: earlier versions wrote vault-relative links.
      for (const base of [notePath, '']) {
        const target = resolveLinkTarget(base, href);
        if (target.kind !== 'vault' || !target.path.startsWith(`${oldDir}/`)) continue;
        return movedLink(target.path) + (/[?#].*$/s.exec(href)?.[0] ?? '');
      }
      return null;
    })
      // They also left spaces unencoded, which does not read as a link.
      .split(`](${oldDir}/`)
      .map((part, i) => {
        const file = i > 0 && /\s/.test(oldDir) ? /^[^\s()]+(?=\))/.exec(part)?.[0] : undefined;
        if (file) return `](${movedLink(`${oldDir}/${file}`)}${part.slice(file.length)}`;
        return i > 0 ? `](${oldDir}/${part}` : part;
      })
      .join('')
  );
}

export interface NoteRename {
  oldPath: string;
  newPath: string;
  /** Whether the attachment folder was renamed along with the note. */
  attachmentsMoved: boolean;
}

/**
 * Applies to a text what renaming a note did to the files on disk. Used for text that was
 * still in the editor at that time; `notePath` is the note the text belongs to.
 */
export function relinkAfterRename(content: string, notePath: string, rename: NoteRename): string {
  const { oldPath, newPath, attachmentsMoved } = rename;
  const relinked = attachmentsMoved
    ? relinkMovedFolder(content, notePath, attachmentDir(oldPath), attachmentDir(newPath))
    : content;
  return replaceWikiLinkTarget(
    relinked,
    posixBasename(oldPath, '.md'),
    posixBasename(newPath, '.md'),
  );
}
