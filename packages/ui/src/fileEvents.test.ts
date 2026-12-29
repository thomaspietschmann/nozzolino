import { describe, it, expect, beforeEach, vi } from 'vitest';
import { IPC } from '@notes-app/common';
import type { NoteRecord } from '@notes-app/common';

/** Files "on disk", served by the mocked main process. */
const disk = new Map<string, string>();
let beforeCopy: Promise<void> = Promise.resolve();

const invoke = vi.fn(async (channel: string, ...args: unknown[]): Promise<unknown> => {
  const [path, content] = args as [string, string];
  if (channel === IPC.FILE_READ) return disk.get(path);
  if (channel === IPC.FILE_WRITE) {
    disk.set(path, content);
    return undefined;
  }
  if (channel === IPC.SYNC_CREATE_CONFLICT_FROM_EXTERNAL) {
    await beforeCopy;
    disk.set('copy.md', disk.get(path)!);
    return { noteId: 'n', notePath: path, conflictFilePath: 'copy.md', detectedAt: new Date() };
  }
  return undefined;
});

(globalThis as unknown as Record<string, unknown>).window = {
  electronAPI: { invoke, on: () => () => {}, platform: 'web', e2eVaultPath: null },
  localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
  innerWidth: 1024,
  addEventListener: () => {},
  removeEventListener: () => {},
};

const { useStore } = await import('./store.js');
const { handleFileChanged } = await import('./fileEvents.js');

const record: NoteRecord = {
  id: 'n',
  path: 'note.md',
  title: 'note',
  emoji: null,
  tags: [],
  outlinks: [],
  modified: new Date(0),
  bodyText: '',
};
/** What the desktop main process and the mobile bridge send after a pull. */
const pulled = { event: 'change' as const, relativePath: 'note.md', record, selfWrite: false };

describe('handleFileChanged', () => {
  beforeEach(() => {
    disk.clear();
    disk.set('note.md', '---\nid: n\n---\nremote edit');
    beforeCopy = Promise.resolve();
    useStore.setState({
      notes: [record],
      activeNoteId: 'n',
      activeNoteContent: 'old body',
      diskBody: 'old body',
      isDirty: false,
      conflicts: [],
    });
  });

  it('reloads the open note when it has no unsaved edits', async () => {
    await handleFileChanged(pulled);
    expect(useStore.getState().activeNoteContent).toBe('remote edit');
    expect(useStore.getState().conflicts).toEqual([]);
  });

  it('keeps both versions when the open note has unsaved edits', async () => {
    useStore.setState({ isDirty: true });
    let release = (): void => {};
    beforeCopy = new Promise((resolve) => (release = resolve));

    const handled = handleFileChanged(pulled);
    // The autosave fires while the conflict copy is still being created.
    const saved = useStore.getState().saveNote('unsaved edit');
    await new Promise((resolve) => setTimeout(resolve, 0));
    release();
    await Promise.all([handled, saved]);

    expect(disk.get('copy.md')).toContain('remote edit');
    expect(disk.get('note.md')).toBe('unsaved edit');
    expect(useStore.getState().conflicts).toHaveLength(1);
  });

  it('does not replace text typed while the new version is being read', async () => {
    const handled = handleFileChanged(pulled);
    useStore.setState({ isDirty: true });
    await handled;
    expect(useStore.getState().activeNoteContent).toBe('old body');
    expect(disk.get('copy.md')).toContain('remote edit');
  });

  it('makes no copy when only the frontmatter changed or the text is our own', async () => {
    disk.set('note.md', '---\nid: n\ntags: [new]\n---\nold body');
    useStore.setState({ isDirty: true });
    await handleFileChanged(pulled);
    expect(disk.has('copy.md')).toBe(false);
    expect(useStore.getState().isDirty).toBe(true);
  });

  it('ignores echoes of our own writes and changes to other notes', async () => {
    await handleFileChanged({ ...pulled, selfWrite: true });
    await handleFileChanged({ ...pulled, relativePath: 'other.md', record: undefined });
    expect(useStore.getState().activeNoteContent).toBe('old body');
  });
});
