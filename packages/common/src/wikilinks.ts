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

/**
 * Extracts all wiki-links from a string of note body content.
 *
 * @param content - Raw body text (Markdown, with frontmatter already stripped).
 * @returns Array of outgoing links in document order. May be empty.
 */
export function parseWikiLinks(content: string): Outlink[] {
  const regex = new RegExp(WIKILINK_REGEX.source, 'g');
  const outlinks: Outlink[] = [];
  let match: RegExpExecArray | null;

  while ((match = regex.exec(content)) !== null) {
    const targetTitle = match[1];
    if (!targetTitle) continue; // guard for noUncheckedIndexedAccess; regex guarantees group 1

    outlinks.push({
      targetTitle: targetTitle.trim(),
      relationshipType: match[2]?.trim() ?? null,
    });
  }

  return outlinks;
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
  return content.replace(
    /\[\[([^\]|]+?)((?:\\?\|){2}[^\]]*)?\]\]/g,
    (match, title: string, rel: string | undefined) =>
      key(title) === wanted ? `[[${newTitle}${rel ?? ''}]]` : match
  );
}
