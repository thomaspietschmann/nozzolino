import { insertTable } from '@notes-app/editor';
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
