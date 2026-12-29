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
  if (event.record) store.upsertNoteRecord(event.record);

  // Skip when selfWrite=true: this event echoes our own autosave, not a foreign edit.
  if (event.event !== 'change' || event.selfWrite) return;
  await store.applyExternalChange(event.relativePath);
}
