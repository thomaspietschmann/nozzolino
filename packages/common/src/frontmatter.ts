import { CORE_SCHEMA, DUMP_SCHEMA, Schema, dump, load, timestampTag } from 'js-yaml';
import type { Frontmatter } from './types.js';

/**
 * Quotes strings that YAML 1.1 readers take for something else (`no`, `12:30`), but keeps
 * timestamps plain, as they have always been written.
 */
const WRITE_SCHEMA = new Schema(DUMP_SCHEMA.tags.filter((tag) => tag !== timestampTag));

/**
 * Parses a .md file's content into structured frontmatter and body text.
 *
 * Expected format:
 *   ---
 *   key: value
 *   ---
 *   body text
 *
 * Rules (ADR-0004):
 * - `tags` is always normalised to an array, never a string.
 * - `created` / `modified` are always kept as ISO 8601 strings, never Date objects.
 *   (We use CORE_SCHEMA to disable js-yaml's automatic timestamp coercion.)
 * - Unknown frontmatter fields are preserved (externally edited files may add fields).
 * - If frontmatter is absent or malformed (invalid YAML, or not a mapping — e.g. a
 *   note starting with a horizontal rule), the whole content is returned as body.
 */
export function parseFrontmatter(content: string): { frontmatter: Frontmatter; body: string } {
  if (!content.startsWith('---\n') && !content.startsWith('---\r\n')) {
    return { frontmatter: { tags: [] }, body: content };
  }

  // Opening delimiter is '---' on the first line. Find where that line ends.
  const startLen = content.indexOf('\n') + 1;

  // Find the closing delimiter: a line that is exactly '---' (trailing blanks allowed).
  const closing = /\n---[ \t]*(?:\r?\n|$)/g;
  closing.lastIndex = startLen;
  const match = closing.exec(content);
  if (!match) {
    return { frontmatter: { tags: [] }, body: content };
  }

  const yamlStr = content.slice(startLen, match.index);
  const body = content.slice(match.index + match[0].length);

  const raw = loadMapping(yamlStr);
  if (!raw) {
    return { frontmatter: { tags: [] }, body: content };
  }

  const frontmatter: Frontmatter = {
    ...raw,
    tags: normalizeTags(raw['tags']),
    id: typeof raw['id'] === 'string' ? raw['id'] : undefined,
    emoji: typeof raw['emoji'] === 'string' ? raw['emoji'] : undefined,
    created: typeof raw['created'] === 'string' ? raw['created'] : undefined,
    modified: typeof raw['modified'] === 'string' ? raw['modified'] : undefined,
  };

  return { frontmatter, body };
}

/**
 * Serializes frontmatter and body back to a complete .md file string.
 *
 * The result is round-trip stable: parsing the output of this function
 * produces the same frontmatter values and body that were passed in.
 */
export function serializeFrontmatter(frontmatter: Frontmatter, body: string): string {
  // dump() always ends with '\n', giving us: ---\n<yaml>---\n<body>
  const yaml = dump(frontmatter as Record<string, unknown>, {
    lineWidth: -1,
    schema: WRITE_SCHEMA,
  });
  return `---\n${yaml}---\n${body}`;
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

/**
 * Loads YAML that must be a mapping. A blank block is an empty mapping; anything else is
 * null — also a block of comments only, which is a Markdown heading between two rules.
 */
function loadMapping(yamlStr: string): Record<string, unknown> | null {
  if (yamlStr.trim() === '') return {};
  try {
    // CORE_SCHEMA prevents js-yaml from auto-converting ISO timestamps to Date objects.
    const raw: unknown = load(yamlStr, { schema: CORE_SCHEMA });
    return typeof raw === 'object' && raw !== null && !Array.isArray(raw) ? (raw as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/**
 * Normalises a raw frontmatter `tags` value to a string array.
 * Handles: YAML list (string[]), single string, undefined/null.
 */
function normalizeTags(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.filter((t): t is string => typeof t === 'string');
  }
  if (typeof value === 'string' && value.trim().length > 0) {
    return [value.trim()];
  }
  return [];
}
