/** Merge text of conflicts that are not resolved yet. */
export interface MergeDraft {
  text: string;
  /** File content of the note that the merge started from. */
  base: string;
  /** The conflict copy as it was then; it may be gone when the draft is opened again. */
  other: string;
}

/**
 * Kept outside of the component, so that looking at another note loses nothing, and in
 * localStorage, because Android may end the app at any time while it is in the background.
 */
const drafts = new Map<string, MergeDraft>();

const keyOf = (vault: string | null, conflictFilePath: string) =>
  `mergeDraft:${vault ?? ''}:${conflictFilePath}`;

export function getMergeDraft(vault: string | null, conflictFilePath: string): MergeDraft | null {
  const key = keyOf(vault, conflictFilePath);
  const draft = drafts.get(key);
  if (draft) return draft;
  try {
    const stored = localStorage.getItem(key);
    return stored ? (JSON.parse(stored) as MergeDraft) : null;
  } catch {
    return null;
  }
}

export function setMergeDraft(
  vault: string | null,
  conflictFilePath: string,
  draft: MergeDraft | null
): void {
  const key = keyOf(vault, conflictFilePath);
  if (draft) drafts.set(key, draft);
  else drafts.delete(key);
  try {
    if (draft) localStorage.setItem(key, JSON.stringify(draft));
    else localStorage.removeItem(key);
  } catch {
    // Storage full: the draft still lives as long as the window.
  }
}
