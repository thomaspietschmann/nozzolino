import { parseFrontmatter } from '@notes-app/common';
import { ipc } from './ipc.js';
import type { FileChangedEvent } from './ipc.js';
import { useStore } from './store.js';

/**
 * Applies a file change reported by the watcher or the sync engine to the store.
 * For the open note this is the ADR-0010 auto-refresh. Reads the store at event time,
 * because state captured by a component can be stale when the event arrives.
 */
export async function handleFileChanged(event: FileChangedEvent): Promise<void> {
  const store = useStore.getState();
  if (event.event === 'unlink') {
    store.removeNoteRecord(event.relativePath);
    return;
  }
  const openPath = (): string | undefined => {
    const { notes, activeNoteId } = useStore.getState();
    return notes.find((n) => n.id === activeNoteId)?.path;
  };
  const isOpen = openPath() === event.relativePath;
  if (event.record) store.upsertNoteRecord(event.record);

  // Skip when selfWrite=true: this event echoes our own autosave, not a foreign edit.
  if (event.event !== 'change' || event.selfWrite || !isOpen) return;

  // Case 1: no unsaved edits — silently reload editor content
  if (!useStore.getState().isDirty) {
    let body: string;
    try {
      body = parseFrontmatter(await ipc.readFile(event.relativePath)).body;
    } catch {
      return; // file may be transiently unavailable
    }
    if (openPath() !== event.relativePath) return; // switched notes meanwhile
    if (!useStore.getState().isDirty) {
      useStore.getState().setActiveNoteContent(body);
      return;
    }
    // The user started typing during the read — continue as case 2.
  }

  // Case 2: local unsaved edits — save the external version as a conflict file.
  // ipc holds back the pending autosave until that copy exists.
  try {
    const record = await ipc.createConflictFromExternal(
      event.relativePath,
      new Date().toISOString(),
    );
    useStore.getState().addConflict(record);
  } catch {
    // ignore — the watcher 'add' event for the conflict file will arrive shortly
  }
}
