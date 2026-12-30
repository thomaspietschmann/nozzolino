import { insertImages, insertLink, insertTable, insertWikilink, retitleWikilinks } from '@notes-app/editor';
import type { EditorView } from '@notes-app/editor';
import { ipc } from './ipc.js';
import { errorMessage, useStore } from './store.js';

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

/** Lets the user choose image files; an empty list if none was chosen. */
function chooseImages(): Promise<File[]> {
  const input = Object.assign(document.createElement('input'), {
    type: 'file',
    accept: 'image/*',
    multiple: true,
    hidden: true,
  });
  // Some WebViews ignore an input outside of the document.
  document.body.append(input);
  return new Promise<File[]>((resolve) => {
    input.addEventListener('change', () => resolve([...(input.files ?? [])]));
    input.addEventListener('cancel', () => resolve([]));
    input.click();
  }).finally(() => input.remove());
}

/** Stores chosen images next to the open note, like pasted ones, and shows them at the cursor. */
export async function pickImages(): Promise<void> {
  const view = activeEditor;
  if (!view) return;
  try {
    const files = await chooseImages();
    const images = files.filter((file) => file.type.startsWith('image/'));
    if (view.isDestroyed) return;
    await insertImages(view, images);
    if (images.length < files.length) throw new Error('Only images can be inserted.');
    if (!view.isDestroyed) view.focus();
  } catch (err) {
    report('Could not insert the image', err);
  }
}

/** Links a chosen file at the cursor of the open note. The file stays where it is. */
export async function linkPickedFile(): Promise<void> {
  const view = activeEditor;
  const { notes, activeNoteId } = useStore.getState();
  const note = notes.find((n) => n.id === activeNoteId);
  if (!view || !note) return;
  try {
    const file = await ipc.pickFileLink(note.path);
    if (!file || view.isDestroyed) return;
    if (!insertLink(file.name, file.href)(view.state, view.dispatch)) {
      throw new Error('A link is not possible at the cursor, e.g. inside code.');
    }
    view.focus();
  } catch (err) {
    report('Could not link the file', err);
  }
}

function report(text: string, err: unknown): void {
  useStore.getState().setNotice({ text: `${text}: ${errorMessage(err)}`, isError: true });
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
