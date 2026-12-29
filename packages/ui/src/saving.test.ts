/**
 * No keystroke may be lost: these tests drive the real store and NoteEditor
 * against an in-memory "disk" and check what ends up in which file.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import type { EditorView } from '@notes-app/editor';
import { relinkAfterRename } from '@notes-app/common';
import type { NoteRecord } from '@notes-app/common';

const editor = vi.hoisted(() => ({
  view: null as EditorView | null,
  serializerError: null as Error | null,
}));

vi.mock('@notes-app/editor', async (importOriginal) => {
  const original = await importOriginal<typeof import('@notes-app/editor')>();
  return {
    ...original,
    EditorView: class extends original.EditorView {
      constructor(...args: ConstructorParameters<typeof original.EditorView>) {
        super(...args);
        editor.view = this;
      }
    },
    toMarkdown: (doc: Parameters<typeof original.toMarkdown>[0]) => {
      if (editor.serializerError) throw editor.serializerError;
      return original.toMarkdown(doc);
    },
  };
});
vi.mock('./components/GraphView.js', () => ({ GraphView: () => null }));

// ─── Fake main process ────────────────────────────────────────────────────────

const disk = new Map<string, string>();
const listeners = new Map<string, Set<(payload?: unknown) => void>>();
const writes: [path: string, content: string][] = [];
const flushAnswers: unknown[] = [];
/** While set, writes wait for it. */
let writeGate: Promise<void> | null = null;
let writeError: Error | null = null;

function record(id: string, path: string): NoteRecord {
  return {
    id,
    path,
    title: path.replace(/\.md$/, ''),
    emoji: null,
    tags: [],
    outlinks: [],
    modified: new Date(0),
    bodyText: '',
  };
}

let copies = 0;
const conflictRecord = (notePath: string, conflictFilePath: string) => ({
  noteId: 'a',
  notePath,
  conflictFilePath,
  detectedAt: new Date(0),
});
const copiesOnDisk = () =>
  [...disk].filter(([path]) => path.startsWith('copy-')).map(([, content]) => content);

const handlers: Record<string, (...args: string[]) => unknown> = {
  'file:read': (path) => {
    if (!disk.has(path!)) throw new Error(`ENOENT: ${path}`);
    return disk.get(path!);
  },
  'file:write': async (path, content, base) => {
    if (writeGate) await writeGate;
    if (writeError) throw writeError;
    // Same rule as writeNote in packages/vault.
    const current = disk.get(path!);
    const outdated = base !== undefined && current !== undefined && current !== base;
    const copy = outdated && current !== content ? `copy-${++copies}.md` : null;
    if (copy) disk.set(copy, current!);
    writes.push([path!, content!]);
    disk.set(path!, content!);
    return copy && conflictRecord(path!, copy);
  },
  'sync:createConflictFromExternal': (path) => {
    const copy = `copy-${++copies}.md`;
    disk.set(copy, disk.get(path!)!);
    return conflictRecord(path!, copy);
  },
  'file:create': (title) => {
    disk.set(`${title}.md`, '');
    return record(`id-${title}`, `${title}.md`);
  },
  'file:rename': (path, title) => {
    if (disk.has(`${title}.md`)) {
      throw new Error(
        `Error invoking remote method 'file:rename': NoteExistsError: A note named "${title}" already exists.`
      );
    }
    const rename = { oldPath: path!, newPath: `${title}.md`, attachmentsMoved: true };
    disk.set(`${title}.md`, relinkAfterRename(disk.get(path!)!, path!, rename));
    disk.delete(path!);
    const renamed = { ...record(`new-id-${title}`, `${title}.md`), bodyText: disk.get(`${title}.md`)! };
    return { renamed, propagated: [], attachmentsMoved: true, conflictsMoved: [] };
  },
  'file:updateFrontmatter': (path) => record('a', path!),
  'file:delete': (path) => void disk.delete(path!),
  'vault:getBacklinks': () => [],
  'app:flushDone': (saved) => void flushAnswers.push(saved),
};

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
Object.assign(window, {
  electronAPI: {
    invoke: async (channel: string, ...args: string[]) => handlers[channel]?.(...args),
    on: (channel: string, handler: () => void) => {
      if (!listeners.has(channel)) listeners.set(channel, new Set());
      listeners.get(channel)!.add(handler);
      return () => listeners.get(channel)!.delete(handler);
    },
    platform: 'darwin',
    e2eVaultPath: null,
  },
});

// jsdom has no layout; ProseMirror measures the cursor to scroll to it.
Range.prototype.getClientRects = () => [new DOMRect(0, 0, 1, 1)] as unknown as DOMRectList;

const { useStore } = await import('./store.js');
const { App } = await import('./App.js');

// ─── Helpers ──────────────────────────────────────────────────────────────────

const state = () => useStore.getState();
const settle = () => act(() => vi.advanceTimersByTimeAsync(0));
const autosave = () => act(() => vi.advanceTimersByTimeAsync(1000));
const typed = () => editor.view!.state.doc.textContent;

/** Types at the end of the document. */
function type(text: string) {
  const view = editor.view!;
  act(() => view.dispatch(view.state.tr.insertText(text, view.state.doc.content.size - 1)));
}

function emit(channel: string, payload?: unknown) {
  act(() => {
    for (const handler of [...(listeners.get(channel) ?? [])]) handler(payload);
  });
}

function deferredWrites(): () => void {
  let open!: () => void;
  writeGate = new Promise((resolve) => (open = resolve));
  return () => {
    writeGate = null;
    open();
  };
}

let root: Root;
let container: HTMLElement;

beforeEach(async () => {
  vi.useFakeTimers();
  disk.clear();
  disk.set('A.md', 'alpha');
  disk.set('B.md', 'beta');
  writes.length = 0;
  flushAnswers.length = 0;
  writeGate = null;
  writeError = null;
  editor.serializerError = null;
  useStore.setState({
    vaultRoot: '/vault',
    notes: [record('a', 'A.md'), record('b', 'B.md')],
    activeNoteId: null,
    activeNoteContent: null,
    isDirty: false,
    saveError: null,
    graphOpen: false,
    conflicts: [],
    activeConflict: null,
  });
  container = document.body.appendChild(document.createElement('div'));
  root = createRoot(container);
  act(() => root.render(createElement(App)));
  await act(() => state().selectNote('a'));
});

afterEach(() => {
  editor.serializerError = null;
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
});

// ─── Tests ────────────────────────────────────────────────────────────────────

describe('pending edits are saved before the editor goes away', () => {
  it('on note switch', async () => {
    type(' one');
    await act(() => state().selectNote('b'));
    expect(disk.get('A.md')).toContain('alpha one');
    expect(disk.get('B.md')).toBe('beta');
    expect(typed()).toBe('beta');
    expect(state().isDirty).toBe(false);
  });

  it('on graph toggle', async () => {
    type(' one');
    await act(() => state().toggleGraph());
    expect(state().graphOpen).toBe(true);
    expect(disk.get('A.md')).toContain('alpha one');
    expect(state().isDirty).toBe(false);
    await act(() => state().toggleGraph());
    expect(typed()).toBe('alpha one');
  });

  it('on note creation, including text inserted right after the call', async () => {
    type(' [[');
    await act(async () => {
      const created = state().createNote('C');
      const view = editor.view!;
      view.dispatch(view.state.tr.insertText('link', view.state.doc.content.size - 1));
      await created;
    });
    expect(disk.get('A.md')).toContain('link');
    expect(disk.get('C.md')).toBe('');
    expect(state().activeNoteId).toBe('id-C');
  });

  it('when typed while the next note is being loaded', async () => {
    const read = handlers['file:read']!;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    handlers['file:read'] = async (path) => {
      await gate;
      return read(path!);
    };
    try {
      let done!: Promise<void>;
      act(() => void (done = state().selectNote('b')));
      await settle();
      type(' late');
      await act(async () => {
        release();
        await done;
      });
    } finally {
      handlers['file:read'] = read;
    }
    expect(disk.get('A.md')).toContain('alpha late');
    expect(typed()).toBe('beta');
  });

  it('when the app is hidden', async () => {
    type(' one');
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    act(() => void document.dispatchEvent(new Event('visibilitychange')));
    await settle();
    expect(disk.get('A.md')).toContain('alpha one');
    vi.restoreAllMocks();
  });

  it('on a flush request from the main process, which gets the result', async () => {
    type(' one');
    emit('app:flushRequest');
    await settle();
    expect(disk.get('A.md')).toContain('alpha one');
    expect(flushAnswers).toEqual([true]);

    writeError = new Error('disk full');
    type(' two');
    emit('app:flushRequest');
    await settle();
    expect(flushAnswers).toEqual([true, false]);
  });

  it.each([
    ['a tag change', 'file:updateFrontmatter', () => state().setTags('a', ['t'])],
    ['ZIP export', 'export:zip', () => state().exportVault()],
    ['opening another vault', 'vault:open', () => state().openVault('/other')],
  ] as [string, string, () => Promise<unknown>][])('before %s', async (_name, channel, run) => {
    let diskAtCall: string | undefined;
    const original = handlers[channel];
    handlers[channel] = () => {
      diskAtCall = disk.get('A.md');
      return channel === 'vault:open' ? [] : record('a', 'A.md');
    };
    try {
      type(' one');
      await act(async () => void (await run()));
    } finally {
      if (original) handlers[channel] = original;
      else delete handlers[channel];
    }
    expect(diskAtCall).toContain('alpha one');
  });

  it('but a deleted note is not written back', async () => {
    type(' one');
    await act(() => state().deleteNote('a'));
    await autosave();
    expect(disk.has('A.md')).toBe(false);
  });
});

describe('saves are bound to their note', () => {
  it('a slow save of A does not end up in B', async () => {
    const finishWrites = deferredWrites();
    type(' one');
    await autosave(); // write of A is running
    let switched!: Promise<void>;
    act(() => void (switched = state().selectNote('b')));
    await act(async () => {
      finishWrites();
      await switched;
    });
    expect(state().activeNoteContent).toBe('beta');
    expect(typed()).toBe('beta');
    type(' two');
    await autosave();
    expect(disk.get('A.md')).toContain('alpha one');
    expect(disk.get('B.md')).toContain('beta two');
  });

  it('saveNote with an explicit id leaves the active note alone', async () => {
    await act(() => state().saveNote('from elsewhere', 'b').then(() => undefined));
    expect(disk.get('B.md')).toBe('from elsewhere');
    expect(state().activeNoteContent).toBe('alpha');
  });

  it('text typed while a save is running stays in the editor and gets saved', async () => {
    const finishWrites = deferredWrites();
    type(' one');
    await autosave();
    type(' two');
    await act(async () => finishWrites());
    await settle();
    expect(typed()).toBe('alpha one two');
    expect(state().isDirty).toBe(true);
    await autosave();
    expect(disk.get('A.md')).toContain('alpha one two');
    expect(state().isDirty).toBe(false);
  });

  it('follows a rename, even if the note gets a new id', async () => {
    const view = editor.view;
    type(' one');
    await act(() => state().renameNote('a', 'Renamed'));
    expect(state().activeNoteId).toBe('new-id-Renamed');
    expect(editor.view).toBe(view); // not remounted
    type(' two');
    await autosave();
    expect(disk.get('Renamed.md')).toContain('alpha one two');
    expect(disk.has('A.md')).toBe(false);
  });

  it('keeps the undo history when the rename changes links in the note', async () => {
    disk.set('A.md', '[[A]]\n\nalpha');
    emit('vault:fileChanged', { event: 'change', relativePath: 'A.md', record: record('a', 'A.md') });
    await settle();
    type(' one');
    await act(() => state().renameNote('a', 'Renamed'));
    expect(typed()).toBe('alpha one');
    expect(state().isDirty).toBe(false);
    act(() => {
      editor.view!.dom.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true, cancelable: true })
      );
    });
    expect(typed()).toBe('alpha');
    await autosave();
    expect(disk.get('Renamed.md')).toBe('[[Renamed]]\n\nalpha');
  });

  /** Runs a rename of A and calls `during` after the files moved but before the UI knows. */
  async function renameWhile(newId: string, during: () => Promise<void>) {
    const rename = handlers['file:rename']!;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    handlers['file:rename'] = async (path, title) => {
      const result = rename(path!, title!) as { renamed: NoteRecord };
      await gate;
      return { ...result, renamed: { ...result.renamed, id: newId } };
    };
    try {
      let renamed!: Promise<void>;
      act(() => void (renamed = state().renameNote('a', 'Renamed')));
      await settle();
      await during();
      await act(async () => {
        release();
        await renamed;
      });
      await settle();
    } finally {
      handlers['file:rename'] = rename;
    }
  }

  it.each([
    ['before the autosave', 0, 'a'],
    ['after the autosave', 1000, 'a'],
    ['after the autosave, with a new id', 1000, 'new-id'],
  ])('text typed during a rename keeps the new links (%s)', async (_case, wait, newId) => {
    disk.set('A.md', '![](A/1.png)\n\n[[A]]\n\nalpha');
    emit('vault:fileChanged', { event: 'change', relativePath: 'A.md', record: record('a', 'A.md') });
    await settle();
    await renameWhile(newId, async () => {
      type(' typed');
      await act(() => vi.advanceTimersByTimeAsync(wait));
    });
    expect(typed()).toContain('alpha typed');
    expect(state().isDirty).toBe(wait === 0); // a save requested meanwhile has succeeded
    type(' more');
    await autosave();
    expect(disk.get('Renamed.md')).toBe('![](Renamed/1.png)\n\n[[Renamed]]\n\nalpha typed more');
    expect(disk.has('A.md')).toBe(false);
    for (const [, content] of writes) expect(content).not.toContain('A/1.png');
    expect(copiesOnDisk()).toEqual([]);
    expect(state().isDirty).toBe(false);
  });

  it('follows an external change of the note id', async () => {
    type(' one');
    act(() => state().upsertNoteRecord(record('other-id', 'A.md')));
    await autosave();
    expect(state().activeNoteId).toBe('other-id');
    expect(disk.get('A.md')).toContain('alpha one');
  });
});

describe('external changes of the open note', () => {
  it('the unlink event of our own running rename does not close the note', async () => {
    const rename = handlers['file:rename']!;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    handlers['file:rename'] = async (path, title) => {
      const result = rename(path!, title!);
      await gate; // links in other notes are being rewritten
      return result;
    };
    try {
      let renamed!: Promise<void>;
      act(() => void (renamed = state().renameNote('a', 'Renamed')));
      await settle();
      emit('vault:fileChanged', { event: 'unlink', relativePath: 'A.md' });
      await act(async () => {
        release();
        await renamed;
      });
      await settle();
    } finally {
      handlers['file:rename'] = rename;
    }
    expect(state().activeNoteId).toBe('new-id-Renamed');
    expect(state().notes.map((n) => n.path)).toEqual(['Renamed.md', 'B.md']);
    type(' one');
    await autosave();
    expect(disk.get('Renamed.md')).toContain('alpha one');
  });

  const changed = (id = 'a') => ({
    event: 'change',
    relativePath: 'A.md',
    record: record(id, 'A.md'),
    selfWrite: false,
  });

  it('a save before the change event arrives keeps the foreign version as a copy', async () => {
    type(' one');
    disk.set('A.md', 'pulled'); // the event is still on its way
    await autosave();
    expect(disk.get('A.md')).toBe('alpha one\n');
    expect(copiesOnDisk()).toEqual(['pulled']);
    expect(state().conflicts).toHaveLength(1);

    // The late event finds our own text; further saves are based on it.
    type(' two');
    emit('vault:fileChanged', changed());
    await settle();
    await autosave();
    expect(disk.get('A.md')).toBe('alpha one two\n');
    expect(copiesOnDisk()).toEqual(['pulled']);
  });

  it('a change that arrives while typing is copied once, not again by the next save', async () => {
    type(' one');
    disk.set('A.md', 'pulled');
    emit('vault:fileChanged', changed());
    await settle();
    await autosave();
    expect(disk.get('A.md')).toBe('alpha one\n');
    expect(copiesOnDisk()).toEqual(['pulled']);
  });

  it('a pulled version with another id loses no edits', async () => {
    const finishWrites = deferredWrites();
    type(' one');
    await autosave(); // queued under the old id
    disk.set('A.md', 'pulled');
    emit('vault:fileChanged', changed('other-id'));
    type(' two');
    await act(async () => finishWrites());
    await settle();
    await autosave();
    expect(state().activeNoteId).toBe('other-id');
    expect(typed()).toBe('alpha one two');
    expect(disk.get('A.md')).toBe('alpha one two\n');
    expect(copiesOnDisk()).toEqual(['pulled']);
    expect(state().isDirty).toBe(false);
  });

  it.each(['vault:fileDeleted', 'vault:fileChanged'])(
    'a deletion by sync (%s) while typing loses no edits',
    async (channel) => {
      type(' one');
      disk.delete('A.md');
      emit(
        channel,
        channel === 'vault:fileDeleted' ? 'A.md' : { event: 'unlink', relativePath: 'A.md' }
      );
      type(' two');
      await act(() => state().selectNote('b'));
      expect(state().activeNoteId).toBe('b');
      expect(disk.get('A.md')).toBe('alpha one two\n');
    }
  );

  it('reload the editor when there are no unsaved edits', async () => {
    disk.set('A.md', 'changed outside');
    emit('vault:fileChanged', { event: 'change', relativePath: 'A.md', record: record('a', 'A.md') });
    await settle();
    expect(typed()).toBe('changed outside');
    expect(state().isDirty).toBe(false);
  });

  it('a delete closes a clean note but keeps one with unsaved edits', async () => {
    type(' one');
    disk.delete('A.md');
    emit('vault:fileChanged', { event: 'unlink', relativePath: 'A.md' });
    expect(state().activeNoteId).toBe('a');
    await autosave();
    expect(disk.get('A.md')).toContain('alpha one');

    disk.delete('A.md');
    emit('vault:fileChanged', { event: 'unlink', relativePath: 'A.md' });
    expect(state().activeNoteId).toBeNull();
  });
});

describe('errors are shown and nothing is dropped', () => {
  const banner = () => container.querySelector('[data-testid="save-error"]')?.textContent ?? '';

  it('a failed write keeps the note open and dirty until a retry succeeds', async () => {
    writeError = new Error('disk full');
    type(' one');
    await autosave();
    expect(banner()).toContain('disk full');
    await act(() => state().selectNote('b'));
    expect(state().activeNoteId).toBe('a');
    expect(typed()).toBe('alpha one');

    writeError = null;
    await act(() => state().selectNote('b'));
    expect(disk.get('A.md')).toContain('alpha one');
    expect(state().activeNoteId).toBe('b');
    expect(banner()).toBe('');
  });

  it('a serializer error is caught, blocks leaving the note and can be discarded', async () => {
    editor.serializerError = new Error('unsupported node');
    type(' one');
    await autosave();
    expect(banner()).toContain('unsupported node');
    await act(() => state().toggleGraph());
    expect(state().graphOpen).toBe(false);
    expect(typed()).toBe('alpha one');
    expect(writes).toEqual([]);

    await act(() => state().discardPendingEdits());
    expect(typed()).toBe('alpha');
    expect(banner()).toBe('');
    expect(disk.get('A.md')).toBe('alpha');
  });

  it('a serializer error is visible on every way to save', async () => {
    editor.serializerError = new Error('unsupported node');
    type(' one');
    const attempts: [string, () => Promise<unknown>][] = [
      ['autosave', () => autosave()],
      ['note switch', () => act(() => state().selectNote('b'))],
      ['tag change', () => act(() => state().setTags('a', ['t']))],
      ['export', () => act(async () => void (await state().exportVault()))],
      ['flush on exit', async () => {
        emit('app:flushRequest');
        await settle();
      }],
      ['rename', () => act(() => expect(state().renameNote('a', 'X')).rejects.toThrow(/not renamed/))],
      ['leaving the page', async () => act(() => void window.dispatchEvent(new Event('pagehide')))],
    ];
    for (const [name, attempt] of attempts) {
      act(() => useStore.setState({ saveError: null }));
      await attempt();
      expect(banner(), name).toContain('unsupported node');
    }
    expect(flushAnswers).toEqual([false]);
    expect(typed()).toBe('alpha one');
    expect(disk.get('A.md')).toBe('alpha');
  });

  it('the conflict resolver does not open over text that cannot be saved', async () => {
    disk.set('A.conflict.md', 'other version');
    const conflict = {
      noteId: 'a',
      notePath: 'A.md',
      conflictFilePath: 'A.conflict.md',
      detectedAt: new Date(0),
    };
    writeError = new Error('disk full');
    type(' one');
    await act(async () => state().setActiveConflict(conflict));
    await settle();
    expect(state().activeConflict).toBeNull();
    expect(typed()).toBe('alpha one');
    expect(banner()).toContain('disk full');

    writeError = null;
    await act(async () => state().setActiveConflict(conflict));
    await settle();
    expect(container.querySelector('textarea')?.value).toContain('alpha one');
    act(() => state().setActiveConflict(null));
  });

  it('the conflict resolver names the version that the merge is based on', async () => {
    disk.set('A.conflict.md', 'other version');
    const original = handlers['sync:resolveConflict'];
    const args: unknown[] = [];
    handlers['sync:resolveConflict'] = (...given) => {
      args.push(...given);
      return { record: record('a', 'A.md'), conflict: null };
    };
    await act(async () =>
      state().setActiveConflict(conflictRecord('A.md', 'A.conflict.md'))
    );
    await settle();
    disk.set('A.md', 'newer'); // arrives while the user merges
    await act(async () =>
      container.querySelector<HTMLButtonElement>('button.bg-emerald-700')!.click()
    );
    await settle();
    if (original) handlers['sync:resolveConflict'] = original;
    else delete handlers['sync:resolveConflict'];
    expect(args[0]).toBe('A.md');
    expect(args[3]).toBe('alpha');
    act(() => state().setActiveConflict(null));
  });

  it('a rename to an existing title shows the error and restores the title', async () => {
    act(() => container.querySelector<HTMLElement>('main h1')!.click());
    const input = container.querySelector<HTMLInputElement>('main input')!;
    await act(async () => {
      const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      setValue.call(input, 'B');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    await settle();
    expect(container.querySelector('[data-testid="rename-error"]')?.textContent).toBe(
      'A note named "B" already exists.'
    );
    expect(container.querySelector('main h1')?.textContent).toBe('A');
  });
});
