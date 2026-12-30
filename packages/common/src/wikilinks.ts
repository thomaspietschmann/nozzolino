import type { Outlink } from './types.js';

/**
 * Canonical wiki-link regex. Single source of truth (ADR-0011).
 *
 * Matches:
 *   [[Note Title]]            → group 1: "Note Title",  group 2: undefined
 *   [[Note Title||client of]] → group 1: "Note Title",  group 2: "client of"
 *   [[Note Title\|\|client of]] → as above; pipes are escaped inside table cells
 *
 * Does NOT match:
 *   [[Title|alias]]  — single pipe is not our separator (used in Markdown tables)
 *
 * Flags: 'g' is intentionally omitted here — callers must create a fresh RegExp
 * with the 'g' flag via `new RegExp(WIKILINK_REGEX.source, 'g')` to avoid the
 * shared lastIndex problem when the regex is used in multiple places concurrently.
 */
export const WIKILINK_REGEX = /\[\[([^\]|]+?)(?:\\?\|\\?\|([^\]]+?))?\]\]/;

/** A wiki-link found in a text; `end` is the index behind it. */
export interface WikiLinkMatch {
  index: number;
  end: number;
  title: string;
  /** What follows the separator; null without one. May be empty. */
  type: string | null;
  /** The separator as written, e.g. `\\|\\|` inside a table; empty without one. */
  separator: string;
}

/**
 * Returns a function that reads the link starting exactly at a position of `text`. It finds
 * the same links as WIKILINK_REGEX (and those with an empty type), but takes linear time for
 * all positions together. The regex runs to the end of the text at every bracket, so a note
 * of many `[` would block the app for minutes.
 */
export function wikiLinkReader(text: string): (index: number) => WikiLinkMatch | null {
  const nextBracket = finder(text, ']');
  const nextPipe = finder(text, '|');

  return (index) => {
    if (!text.startsWith('[[', index)) return null;
    const start = index + 2;
    const bracket = nextBracket(start);
    if (bracket === -1 || text[bracket + 1] !== ']') return null;
    const pipe = nextPipe(start);
    let titleEnd = bracket;
    let separator = '';
    if (pipe !== -1 && pipe < bracket) {
      // The pipes are escaped inside table cells.
      titleEnd = pipe - 1 > start && text[pipe - 1] === '\\' ? pipe - 1 : pipe;
      const second = text[pipe + 1] === '\\' ? pipe + 2 : pipe + 1;
      if (text[second] !== '|') return null; // one pipe is no separator
      separator = text.slice(titleEnd, second + 1);
    }
    if (titleEnd === start) return null;
    const type = separator ? text.slice(titleEnd + separator.length, bracket) : null;
    return { index, end: bracket + 2, title: text.slice(start, titleEnd), type, separator };
  };
}

/** All links of a text in document order. */
export function findWikiLinks(text: string): WikiLinkMatch[] {
  const links: WikiLinkMatch[] = [];
  const read = wikiLinkReader(text);
  let index = text.indexOf('[[');
  while (index !== -1) {
    const link = read(index);
    if (link) links.push(link);
    index = text.indexOf('[[', link?.end ?? index + 1);
  }
  return links;
}

/** `indexOf` that remembers its last result, so growing positions search no part twice. */
export function finder(text: string, char: string): (from: number) => number {
  let searchedFrom = Infinity;
  let found = -1;
  return (from) => {
    if (from < searchedFrom || (found !== -1 && found < from)) {
      searchedFrom = from;
      found = text.indexOf(char, from);
    }
    return found;
  };
}

/** A Markdown inline link or image found in a text; `end` is the index behind it. */
export interface InlineLinkMatch {
  index: number;
  end: number;
  label: string;
  target: string;
}

/**
 * Finds `[label](target)` in linear time; `accept` can leave out a start position. The label
 * may be empty, the target not. Neither knows nesting or escapes.
 */
export function findInlineLinks(
  text: string,
  accept: (index: number) => boolean = () => true
): InlineLinkMatch[] {
  const links: InlineLinkMatch[] = [];
  const nextBracket = finder(text, ']');
  const nextParen = finder(text, ')');

  let index = text.indexOf('[');
  while (index !== -1) {
    let next = index + 1;
    if (accept(index)) {
      const bracket = nextBracket(index + 1);
      if (bracket === -1) break;
      const paren = text[bracket + 1] === '(' ? nextParen(bracket + 2) : -1;
      if (paren > bracket + 2) {
        const label = text.slice(index + 1, bracket);
        links.push({ index, end: paren + 1, label, target: text.slice(bracket + 2, paren) });
        next = paren + 1;
      }
    }
    index = text.indexOf('[', next);
  }
  return links;
}

/** Replaces each match with the result of `replace`. */
export function replaceMatches<T extends { index: number; end: number }>(
  text: string,
  matches: T[],
  replace: (match: T) => string
): string {
  let result = '';
  let done = 0;
  for (const match of matches) {
    result += text.slice(done, match.index) + replace(match);
    done = match.end;
  }
  return result + text.slice(done);
}

/**
 * Extracts all wiki-links from a string of note body content.
 *
 * @param content - Raw body text (Markdown, with frontmatter already stripped).
 * @returns Array of outgoing links in document order. May be empty.
 */
export function parseWikiLinks(content: string): Outlink[] {
  return findWikiLinks(content)
    .filter(({ type }) => type !== '')
    .map(({ title, type }) => ({
      targetTitle: title.trim(),
      relationshipType: type?.trim() ?? null,
    }));
}

/**
 * Rewrites all wiki-links pointing at `oldTitle` to point at `newTitle`.
 * Preserves the relationship type (the ||TYPE part) unchanged.
 *
 * Algorithm: technical-guidelines §9. Links resolve without regard to case and outer
 * spaces, so those variants are rewritten too.
 *
 * @param content   - Full file content (frontmatter + body).
 * @param oldTitle  - Title to find.
 * @param newTitle  - Replacement title string.
 * @param exactCase - Leave links in different case alone, because another note has that title.
 * @returns Updated content. If no links matched, the original string is returned as-is.
 */
export function replaceWikiLinkTarget(
  content: string,
  oldTitle: string,
  newTitle: string,
  exactCase = false
): string {
  const key = (title: string) => (exactCase ? title.trim() : title.trim().toLowerCase());
  const wanted = key(oldTitle);
  return replaceMatches(content, findWikiLinks(content), (link) =>
    key(link.title) === wanted
      ? `[[${newTitle}${link.separator}${link.type ?? ''}]]`
      : content.slice(link.index, link.end)
  );
}
