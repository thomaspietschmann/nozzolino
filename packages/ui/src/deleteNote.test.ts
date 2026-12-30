import { afterEach, describe, expect, it, vi } from 'vitest';
import type { NoteRecord } from '@notes-app/common';
import { noteMenuItems } from './components/ContextMenu.js';
import { useStore } from './store.js';

afterEach(() => vi.unstubAllGlobals());

describe('delete in the context menu of a note', () => {
  const choose = async (answer: boolean) => {
    const confirm = vi.fn(() => answer);
    const deleteNote = vi.fn(async () => undefined);
    vi.stubGlobal('window', { confirm });
    useStore.setState({ notes: [{ id: 'a', title: 'Plans' } as NoteRecord], deleteNote });
    noteMenuItems('a').find((item) => item.label === 'Delete note')!.run();
    await Promise.resolve();
    return { confirm, deleteNote };
  };

  it('asks first and keeps the note when declined', async () => {
    const { confirm, deleteNote } = await choose(false);
    expect(confirm).toHaveBeenCalledWith('Delete “Plans”?');
    expect(deleteNote).not.toHaveBeenCalled();
  });

  it('deletes when confirmed', async () => {
    const { deleteNote } = await choose(true);
    expect(deleteNote).toHaveBeenCalledWith('a');
  });
});
