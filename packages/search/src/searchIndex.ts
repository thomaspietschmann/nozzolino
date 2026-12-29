import type { NoteRecord, SearchResult, SearchSnippet } from '@notes-app/common';
import { SEARCH_SNIPPET_LENGTH } from '@notes-app/common';

// ─── Types ────────────────────────────────────────────────────────────────────

interface IndexEntry {
  note: NoteRecord;
  title: string;
  /**
   * Body variants a term may match: Markdown with escapes resolved (so code and
   * link targets are found) and stripped text (so formatting does not split a match).
   */
  body: string[];
}

export interface SearchIndex {
  entries: IndexEntry[];
}

// ─── Build ────────────────────────────────────────────────────────────────────

/** Prepare the normalised texts that `search()` scans. */
export function buildIndex(notes: NoteRecord[]): SearchIndex {
  return {
    entries: notes.map((note) => ({
      note,
      title: normalize(note.title),
      body: [rawText(note.bodyText), normalize(stripMarkdown(note.bodyText))],
    })),
  };
}

// ─── Query ────────────────────────────────────────────────────────────────────

/**
 * Case-insensitive exact substring search over title and body. Every
 * whitespace-separated term must occur; no query syntax, stemming or fuzziness.
 * Title hits rank first.
 */
export function search(searchIdx: SearchIndex, rawQuery: string): SearchResult[] {
  const phrase = normalize(rawQuery);
  if (!phrase) return [];

  const terms = phrase.split(' ').map(matcher);
  const phraseRe = matcher(phrase);

  const results: SearchResult[] = [];
  for (const { note, title, body } of searchIdx.entries) {
    const found = terms.every((re) => re.test(title) || body.some((text) => re.test(text)));
    if (!found) continue;

    const score =
      (phraseRe.test(title) ? 4 : 0) +
      (terms.every((re) => re.test(title)) ? 2 : 0) +
      (body.some((text) => phraseRe.test(text)) ? 1 : 0);

    results.push({
      noteId: note.id,
      title: note.title,
      snippet: makeSnippet(note.bodyText, rawQuery),
      score,
    });
  }

  return results.sort((a, b) => b.score - a.score || a.title.localeCompare(b.title));
}

// ─── Snippet ──────────────────────────────────────────────────────────────────

/**
 * Extract a ~SEARCH_SNIPPET_LENGTH char excerpt around the first occurrence of
 * the query (or of its first term found in the body). Returns plain text parts;
 * the caller decides how to highlight `match`.
 */
export function makeSnippet(bodyText: string, query: string): SearchSnippet {
  const plain = normalize(stripMarkdown(bodyText));
  const phrase = normalize(query);
  const needles = phrase ? [phrase, ...phrase.split(' ')] : [];
  const sources = [plain, rawText(bodyText)];

  for (const needle of needles) {
    const re = matcher(needle);
    for (const text of sources) {
      const hit = re.exec(text);
      if (!hit) continue;

      const matchEnd = hit.index + hit[0].length;
      const start = Math.max(0, hit.index - Math.floor(SEARCH_SNIPPET_LENGTH / 2));
      const end = Math.max(matchEnd, Math.min(text.length, start + SEARCH_SNIPPET_LENGTH));
      return {
        before: (start > 0 ? '…' : '') + text.slice(start, hit.index),
        match: hit[0],
        after: text.slice(matchEnd, end) + (end < text.length ? '…' : ''),
      };
    }
  }

  // No body match (e.g. title-only hit) — show the opening
  const opening = plain.slice(0, SEARCH_SNIPPET_LENGTH);
  const ellipsis = plain.length > SEARCH_SNIPPET_LENGTH ? '…' : '';
  return { before: opening + ellipsis, match: '', after: '' };
}

/** Compose umlauts and collapse whitespace so equal text compares equal. */
function normalize(text: string): string {
  return text.normalize('NFC').replace(/\s+/g, ' ').trim();
}

/** Body text with the backslash escapes written by the Markdown serializer removed. */
function rawText(body: string): string {
  return normalize(body.replace(/\\([!-/:-@[-`{-~])/g, '$1'));
}

/** Case-insensitive literal matcher (Unicode-aware, so `ü` matches `Ü`). */
function matcher(literal: string): RegExp {
  return new RegExp(literal.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&'), 'iu');
}

/**
 * Strip Markdown syntax from text, leaving readable plain text suitable for
 * snippet display and as an additional search text.
 */
export function stripMarkdown(text: string): string {
  return (
    text
      // Fenced code blocks
      .replace(/```[\s\S]*?```/g, '')
      // Inline code
      .replace(/`[^`\n]+`/g, '')
      // Wikilinks [[Title||type]] or [[Title]] → keep title
      .replace(/\[\[([^\]|]+)(?:\|\|[^\]]+)?\]\]/g, '$1')
      // Markdown links [text](url) → keep text
      .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
      // Heading markers at line start
      .replace(/^#{1,6}\s+/gm, '')
      // Horizontal rules
      .replace(/^[-*_]{3,}\s*$/gm, '')
      // Bold + italic (*** or ___)
      .replace(/\*{3}([^*]+)\*{3}/g, '$1')
      .replace(/_{3}([^_]+)_{3}/g, '$1')
      // Bold (** or __)
      .replace(/\*{2}([^*]+)\*{2}/g, '$1')
      .replace(/_{2}([^_]+)_{2}/g, '$1')
      // Italic (* or _)
      .replace(/\*([^*]+)\*/g, '$1')
      .replace(/_([^_]+)_/g, '$1')
      // Blockquote markers
      .replace(/^>\s*/gm, '')
      // List markers
      .replace(/^[\s]*[-*+]\s+/gm, '')
      .replace(/^[\s]*\d+\.\s+/gm, '')
      // Collapse whitespace
      .replace(/\s+/g, ' ')
      .trim()
  );
}

// ─── Tag helpers ──────────────────────────────────────────────────────────────

/** Return all distinct tags used across the vault, sorted alphabetically. */
export function getAllTags(notes: NoteRecord[]): string[] {
  const tagSet = new Set<string>();
  for (const note of notes) {
    for (const tag of note.tags) {
      tagSet.add(tag);
    }
  }
  return [...tagSet].sort();
}

/**
 * Return notes that have ALL of the given tags (AND logic).
 * If `tags` is empty, all notes are returned.
 */
export function filterByTags(notes: NoteRecord[], tags: string[]): NoteRecord[] {
  if (tags.length === 0) return notes;
  return notes.filter((n) => tags.every((t) => n.tags.includes(t)));
}

export interface TagMatch {
  tag: string;
  /** Notes carrying the tag, most recently modified first. */
  notes: NoteRecord[];
}

/** Tags whose name contains the query (a leading `#` is optional); exact names first. */
export function matchTags(notes: NoteRecord[], query: string): TagMatch[] {
  const needle = normalize(query).replace(/^#/, '').toLowerCase();
  if (!needle) return [];
  const name = (tag: string) => normalize(tag).toLowerCase();
  return getAllTags(notes)
    .filter((tag) => name(tag).includes(needle))
    .sort((a, b) => Number(name(b) === needle) - Number(name(a) === needle))
    .map((tag) => ({
      tag,
      notes: filterByTags(notes, [tag]).sort((a, b) => b.modified.getTime() - a.modified.getTime()),
    }));
}
