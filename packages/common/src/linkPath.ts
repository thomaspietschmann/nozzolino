import { posixBasename, posixDirname, posixJoin } from './posixPath.js';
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

/** A file outside the vault that was linked on Android. Only that device can open it. */
export function isAndroidFileLink(href: string): boolean {
  return /^\s*content:\/\//i.test(href);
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

/**
 * Points the links of the note at `notePath` into `oldDir` to `newDir` instead.
 *
 * Earlier versions wrote vault-relative links. A link is only read that way if `exists`
 * denies its note-relative target: "Note/a.png" in "sub/Other.md" may well mean
 * "sub/Note/a.png", which has not moved.
 */
export function relinkMovedFolder(
  content: string,
  notePath: string,
  oldDir: string,
  newDir: string,
  exists: (path: string) => boolean,
): string {
  const movedLink = (path: string) =>
    encodeLinkPath(relativeTo(notePath, newDir + path.slice(oldDir.length)));
  const relinked = rewriteLinkDestinations(content, (href) => {
    for (const base of [notePath, '']) {
      const target = resolveLinkTarget(base, href);
      if (target.kind !== 'vault') continue;
      if (target.path.startsWith(`${oldDir}/`)) return movedLink(target.path) + hrefSuffix(href);
      if (exists(target.path)) return null;
    }
    return null;
  });
  return relinkUnencoded(relinked, notePath, oldDir, movedLink, exists);
}

/** Query and fragment of a link destination. */
function hrefSuffix(href: string): string {
  return /[?#].*$/s.exec(href)?.[0] ?? '';
}

/** Earlier versions also left spaces unencoded, which does not read as a link. */
function relinkUnencoded(
  content: string,
  notePath: string,
  oldDir: string,
  movedLink: (path: string) => string,
  exists: (path: string) => boolean,
): string {
  if (!/\s/.test(oldDir)) return content;
  const isOther = (path: string) => {
    const own = posixJoin(posixDirname(notePath), path).replace(/^\.\//, '');
    return own !== path && exists(own);
  };
  return content
    .split(`](${oldDir}/`)
    .map((part, i) => {
      const file = i > 0 ? /^[^\s()]+(?=\))/.exec(part)?.[0] : undefined;
      if (file && !isOther(`${oldDir}/${file}`)) return `](${movedLink(`${oldDir}/${file}`)}${part.slice(file.length)}`;
      return i > 0 ? `](${oldDir}/${part}` : part;
    })
    .join('');
}

/** Applies `rewrite` to everything outside of fenced code blocks and inline code. */
function outsideCode(markdown: string, rewrite: (text: string) => string): string {
  const code =
    /^ {0,3}(`{3,}|~{3,})[^\n]*\n(?:[\s\S]*?\n)??(?: {0,3}\1[`~]*[ \t]*$|(?![\s\S]))|(?<!`)(`+)(?!`)(?:(?!\n[ \t]*\n)[\s\S])*?(?<!`)\2(?!`)/gm;
  let result = '';
  let end = 0;
  for (const match of markdown.matchAll(code)) {
    result += rewrite(markdown.slice(end, match.index)) + match[0];
    end = match.index + match[0].length;
  }
  return result + rewrite(markdown.slice(end));
}

/**
 * Keeps links valid after a note was moved to another folder. `notePath` is the note the
 * text belongs to; for the moved note that is its new path. Its links are relative to the
 * old folder and are rebased; in other notes only links to the moved files change.
 *
 * `exists` tells note-relative links from the vault-relative ones of earlier versions.
 */
export function relinkMovedNote(
  content: string,
  notePath: string,
  move: NoteRename,
  exists?: (path: string) => boolean,
): string {
  const { oldPath, newPath, attachmentsMoved } = move;
  const isMovedNote = notePath === newPath;
  const has = exists ?? (() => true);
  const oldDir = attachmentDir(oldPath);
  const newDir = attachmentDir(newPath);
  const pathAfter = (path: string) => {
    if (path === oldPath) return newPath;
    const inDir = attachmentsMoved && path.startsWith(`${oldDir}/`);
    return inDir ? newDir + path.slice(oldDir.length) : path;
  };
  const linkTo = (path: string) => encodeLinkPath(relativeTo(notePath, path));

  const relinked = outsideCode(content, (text) =>
    rewriteLinkDestinations(text, (href) => {
      const target = resolveLinkTarget(isMovedNote ? oldPath : notePath, href);
      if (target.kind === 'outside' && target.path.startsWith('../')) {
        return isMovedNote ? linkTo(target.path) + hrefSuffix(href) : null;
      }
      if (target.kind !== 'vault') return null;
      const legacy = resolveLinkTarget('', href);
      const legacyPath = legacy.kind === 'vault' ? legacy.path : target.path;
      const isMoved = (path: string) => pathAfter(path) !== path;
      if (!isMovedNote && !isMoved(target.path) && !isMoved(legacyPath)) return null;

      let path = target.path;
      if (!isMoved(path) && !has(path) && (isMoved(legacyPath) || has(legacyPath))) {
        path = legacyPath;
      }
      if (!isMovedNote && !isMoved(path)) return null;
      path = pathAfter(path);
      const current = resolveLinkTarget(notePath, href);
      if (current.kind === 'vault' && current.path === path) return null;
      return linkTo(path) + hrefSuffix(href);
    }),
  );
  if (!attachmentsMoved) return relinked;
  return relinkUnencoded(
    relinked,
    isMovedNote ? oldPath : notePath,
    oldDir,
    (path) => linkTo(pathAfter(path)),
    exists ?? (() => false),
  );
}

export interface NoteRename {
  oldPath: string;
  newPath: string;
  /** Whether the attachment folder was renamed along with the note. */
  attachmentsMoved: boolean;
}

export interface RelinkOptions {
  /** Whether there is a file at a vault path, see relinkMovedFolder. */
  exists?: (path: string) => boolean;
  /** See replaceWikiLinkTarget. */
  exactCase?: boolean;
}

/**
 * Applies to a text what renaming or moving a note did to the files on disk. Used for text that was
 * still in the editor at that time; `notePath` is the note the text belongs to.
 */
export function relinkAfterRename(
  content: string,
  notePath: string,
  rename: NoteRename,
  { exists = () => false, exactCase = false }: RelinkOptions = {},
): string {
  const { oldPath, newPath, attachmentsMoved } = rename;
  if (posixDirname(oldPath) !== posixDirname(newPath)) {
    return relinkMovedNote(content, notePath, rename);
  }
  const relinked = attachmentsMoved
    ? relinkMovedFolder(content, notePath, attachmentDir(oldPath), attachmentDir(newPath), exists)
    : content;
  return replaceWikiLinkTarget(
    relinked,
    posixBasename(oldPath, '.md'),
    posixBasename(newPath, '.md'),
    exactCase,
  );
}
