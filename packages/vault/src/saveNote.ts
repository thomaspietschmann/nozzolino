import { parseFrontmatter, serializeFrontmatter } from '@notes-app/common';
import type { Frontmatter } from '@notes-app/common';

/**
 * Merges an editor body with the existing frontmatter, persisting the note's
 * id/created/modified fields (ADR-0006). Pure function — no file I/O.
 *
 * @param rawExisting - Current file content from disk, or null for brand-new files.
 * @param body        - Editor output: plain Markdown, no frontmatter block.
 * @param opts.id     - In-memory id to assign when the file has none yet.
 * @param opts.replaceId - Assign it even if the file has one, because that id belongs to
 *                         another note (the file is a copy of it).
 */
export function mergeForSave(
  rawExisting: string | null,
  body: string,
  opts: { id: string; replaceId?: boolean }
): string {
  const existing: Frontmatter = rawExisting
    ? parseFrontmatter(rawExisting).frontmatter
    : { tags: [] };

  const now = new Date().toISOString();

  const merged: Frontmatter = {
    ...existing,
    id: opts.replaceId ? opts.id : (existing.id ?? opts.id),
    tags: existing.tags,
    created: existing.created ?? now,
    modified: now,
  };

  return serializeFrontmatter(merged, body);
}
