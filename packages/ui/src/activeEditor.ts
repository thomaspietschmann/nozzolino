import { insertTable, insertWikilink, retitleWikilinks } from '@notes-app/editor';
import type { EditorView } from '@notes-app/editor';

let activeEditor: EditorView | null = null;

/** Registers the mounted editor so that toolbars and the palette can act on it. */
export function setActiveEditor(view: EditorView | null): void {
  activeEditor = view;
}

/** Puts the cursor into the open note. */
export function focusActiveEditor(): void {
  activeEditor?.focus();
}

/** Inserts an empty 3 x 3 table at the cursor of the open note. */
export function insertTableInActiveEditor(): void {
  if (!activeEditor) return;
  insertTable()(activeEditor.state, activeEditor.dispatch);
  activeEditor.focus();
}

/** Text selected in the open note; empty if it spans lines. */
export function getSelectedText(): string {
  if (!activeEditor) return '';
  const { from, to } = activeEditor.state.selection;
  const text = activeEditor.state.doc.textBetween(from, to, '\n', '\n').trim();
  return text.includes('\n') ? '' : text;
}

/** Inserts `[[title||type]]` at the cursor of the open note. False where that is not possible. */
export function insertLinkInActiveEditor(title: string, relationshipType: string | null): boolean {
  if (!activeEditor) return false;
  const inserted = insertWikilink(title, relationshipType)(activeEditor.state, activeEditor.dispatch);
  if (inserted) activeEditor.focus();
  return inserted;
}

/** Changes the links to `from` in the open note, unsaved ones included. */
export function retitleLinksInActiveEditor(from: string, to: string): void {
  if (activeEditor) retitleWikilinks(from, to)(activeEditor.state, activeEditor.dispatch);
}
