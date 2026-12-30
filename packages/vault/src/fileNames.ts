/** Replaces characters that are not allowed in file names. */
export function replaceReserved(name: string): string {
  return name.replace(/[/\\:*?"<>|]/g, '-');
}

/**
 * File name (without `.md`) for a note title; may be empty. Leading dots are dropped:
 * the scan, sync and export skip hidden files, so the note would vanish.
 */
export function sanitizeTitle(title: string): string {
  return replaceReserved(title).replace(/^[.\s]+/, '').trimEnd();
}

/**
 * Folds a file name so that names colliding on case-insensitive file systems compare
 * equal. Upper-casing first covers full case folding: APFS treats "Straße" and "Strasse"
 * as the same name.
 */
export function foldFileName(name: string): string {
  return name.normalize('NFC').toUpperCase().toLowerCase().normalize('NFC');
}

/**
 * Returns `title`, or `title 2`, `title 3`, … — the first one whose .md file is
 * not in `taken` (a set of names passed through foldFileName).
 */
export function pickFreeTitle(title: string, taken: ReadonlySet<string>): string {
  const isTaken = (t: string) => taken.has(foldFileName(`${sanitizeTitle(t)}.md`));
  let candidate = title;
  for (let n = 2; isTaken(candidate); n++) candidate = `${title} ${n}`;
  return candidate;
}
