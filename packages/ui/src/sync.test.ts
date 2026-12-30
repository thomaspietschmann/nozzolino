/** What the user sees of sync: status dot, details, conflicts, pull to sync, phone controls. */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import type { ConflictRecord, NoteRecord, SyncReport } from '@notes-app/common';

vi.mock('./components/GraphView.js', () => ({ GraphView: () => null }));

const disk = new Map<string, string>();
const listeners = new Map<string, Set<(payload?: unknown) => void>>();
const calls: [channel: string, ...args: unknown[]][] = [];
let syncMode = 'server';

const record = (id: string, path: string): NoteRecord => ({
  id,
  path,
  title: path.replace(/\.md$/, ''),
  emoji: null,
  tags: [],
  outlinks: [],
  modified: new Date(0),
  bodyText: '',
});
const conflict = (conflictFilePath = 'A.copy.md'): ConflictRecord => ({
  noteId: 'a',
  notePath: 'A.md',
  conflictFilePath,
  detectedAt: new Date(0),
});

let onForceSync: () => void = () => {};
const handlers: Record<string, (...args: never[]) => unknown> = {
  'vault:open': () => [record('a', 'A.md'), record('b', 'B.md')],
  'vault:getRelationshipTypes': () => [],
  'vault:getBacklinks': () => [],
  'vault:getRecent': () => [],
  'sync:getConfig': () => ({ syncMode }),
  'sync:forceSync': () => onForceSync(),
  'file:read': (path: string) => {
    if (!disk.has(path)) throw new Error(`ENOENT: ${path}`);
    return disk.get(path);
  },
  'file:write': (path: string, content: string) => {
    disk.set(path, content);
    return null;
  },
  'file:move': (path: string, dir: string) => {
    const move = (from: string) => {
      disk.set(`${dir}/${from}`, disk.get(from)!);
      disk.delete(from);
      return { from, to: `${dir}/${from}` };
    };
    const renamed = { ...record('a', move(path).to), title: 'A' };
    return { renamed, propagated: [], attachmentsMoved: false, conflictsMoved: [move('A.copy.md')] };
  },
  'file:delete': (path: string) => void disk.delete(path),
  'sync:resolveConflict': (path: string, copy: string, merged: string, base: string) => {
    // Same rule as resolveConflict in packages/vault.
    const newer = disk.get(path) !== base && disk.get(path) !== merged;
    if (newer) disk.set('A.newer.md', disk.get(path)!);
    disk.set(path, merged);
    disk.delete(copy);
    return { record: record('a', path), conflict: newer ? conflict('A.newer.md') : null };
  },
};

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
Object.assign(window, {
  electronAPI: {
    invoke: async (channel: string, ...args: never[]) => {
      calls.push([channel, ...args]);
      return handlers[channel]?.(...args);
    },
    on: (channel: string, handler: () => void) => {
      if (!listeners.has(channel)) listeners.set(channel, new Set());
      listeners.get(channel)!.add(handler);
      return () => listeners.get(channel)!.delete(handler);
    },
    platform: 'linux',
    e2eVaultPath: null,
  },
});

const { useStore } = await import('./store.js');
const { App } = await import('./App.js');
const { syncIndicator } = await import('./syncIndicator.js');
const { setMergeDraft } = await import('./mergeDrafts.js');

const state = () => useStore.getState();
const settle = () => act(() => vi.advanceTimersByTimeAsync(0));
const find = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const dot = () => find('sync-dot')?.dataset['state'];
const click = async (el: HTMLElement | null | undefined) => {
  await act(async () => el!.click());
  await settle();
};
const button = (label: string) =>
  [...container.querySelectorAll('button')].find((b) => b.textContent?.includes(label));
const emit = (channel: string, payload?: unknown) =>
  act(() => {
    for (const handler of [...(listeners.get(channel) ?? [])]) handler(payload);
  });
const report = (r: SyncReport) => emit('sync:statusChanged', r);
const forced = () => calls.filter(([channel]) => channel === 'sync:forceSync');
const mergeBox = () => find('merge-text') as HTMLTextAreaElement | null;
const typeMerge = (text: string) =>
  act(() => {
    const box = mergeBox()!;
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(box, text);
    box.dispatchEvent(new Event('input', { bubbles: true }));
  });

const initial = useStore.getState();
let root: Root;
let container: HTMLElement;

async function start(open = true) {
  act(() => root.render(createElement(App)));
  await settle();
  if (open) await act(() => state().openVault('/vault'));
  await settle();
}

beforeEach(() => {
  vi.useFakeTimers();
  setMergeDraft('/vault', 'A.copy.md', null);
  localStorage.clear();
  disk.clear();
  disk.set('A.md', 'alpha');
  disk.set('B.md', 'beta');
  disk.set('A.copy.md', 'other');
  calls.length = 0;
  listeners.clear();
  syncMode = 'server';
  onForceSync = () => {};
  useStore.setState(initial, true);
  container = document.body.appendChild(document.createElement('div'));
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
});

describe('status dot', () => {
  const base = {
    vaultRoot: '/v',
    syncMode: 'server' as const,
    syncStatus: 'synced' as const,
    syncDetail: null,
    online: true,
    conflicts: [] as ConflictRecord[],
    saveError: null,
    isDirty: false,
  };
  it.each([
    ['everything is on the server', {}, 'synced'],
    ['a pass is running', { syncStatus: 'syncing' }, 'syncing'],
    ['there is unsaved text', { isDirty: true }, 'syncing'],
    ['the server fails', { syncStatus: 'error' }, 'error'],
    ['the network is gone', { online: false }, 'offline'],
    ['the engine finds no network', { syncStatus: 'offline' }, 'offline'],
    ['a conflict is unresolved', { conflicts: [conflict()] }, 'error'],
    ['a save fails', { saveError: 'EACCES' }, 'error'],
    ['Syncthing does the work', { syncMode: 'syncthing' }, 'unmanaged'],
    ['Syncthing has no network', { syncMode: 'syncthing', online: false }, 'offline'],
    ['Syncthing left a conflict', { syncMode: 'syncthing', conflicts: [conflict()] }, 'error'],
    ['a save fails with Syncthing', { syncMode: 'syncthing', saveError: 'EACCES' }, 'error'],
    ['sync is off', { syncMode: 'none' }, 'unmanaged'],
    ['sync is off and the network gone', { syncMode: 'none', online: false }, 'unmanaged'],
    ['the settings are not loaded', { syncMode: null }, 'unmanaged'],
    ['no vault is open', { vaultRoot: null }, 'unmanaged'],
  ] as const)('when %s', (_situation, change, expected) => {
    expect(syncIndicator({ ...base, ...(change as object) }).dot).toBe(expected);
  });

  it('is on every screen and not green before the first pass has finished', async () => {
    await start(false);
    expect(dot()).toBe('unmanaged'); // vault picker
    await act(() => state().openVault('/vault'));
    expect(dot()).toBe('syncing');
    report({ status: 'synced' });
    expect(dot()).toBe('synced');
    await act(() => state().selectNote('a'));
    expect(dot()).toBe('synced');
    await act(() => state().openConflict(conflict()));
    expect(find('conflict-resolver')).not.toBeNull();
    expect(dot()).toBe('synced');
    act(() => state().setSearchOpen(true));
    expect(dot()).toBe('synced');
  });

  it('stays red during retries and while a conflict is unresolved', async () => {
    await start();
    report({ status: 'error', detail: 'The sync server cannot be reached.' });
    report({ status: 'syncing' });
    expect(dot()).toBe('error');
    report({ status: 'synced' });
    expect(dot()).toBe('synced');

    emit('vault:conflictDetected', conflict());
    report({ status: 'synced' });
    expect(dot()).toBe('error');
    emit('vault:conflictRemoved', 'A.copy.md');
    expect(dot()).toBe('synced');
  });

  it('shows the reason and the last sync on tap, without a note open', async () => {
    await start();
    report({ status: 'synced' });
    const syncedAt = new Date().toLocaleString();
    await act(() => vi.advanceTimersByTimeAsync(60_000));
    report({ status: 'error', detail: 'The sync server rejected the token.' });
    expect(find('sync-panel')).toBeNull();
    await click(find('sync-dot'));
    expect(find('sync-detail')?.textContent).toBe('The sync server rejected the token.');
    expect(find('last-synced')?.textContent).toBe(`Last synced: ${syncedAt}`);

    // Also known after a restart.
    act(() => useStore.setState({ lastSyncedAt: null }));
    await act(() => state().openVault('/vault'));
    await click(find('sync-dot'));
    expect(find('last-synced')?.textContent).toBe(`Last synced: ${syncedAt}`);
  });

  it('forgets the old state when the sync settings change', async () => {
    await start();
    report({ status: 'synced' });
    await act(() => state().changeSyncSettings({ syncMode: 'none' }));
    expect(dot()).toBe('unmanaged');
    await act(() => state().changeSyncSettings({ syncMode: 'server' }));
    expect(dot()).toBe('syncing');
    expect(state().lastSyncedAt).toBeNull();
  });

  it('belongs to the vault: settings are read again after a switch', async () => {
    await start();
    report({ status: 'synced' });
    expect(dot()).toBe('synced');
    syncMode = 'syncthing';
    await act(() => state().openVault('/other'));
    await settle();
    expect(dot()).toBe('unmanaged');
  });

  it('learns of conflicts that are found while the vault opens', async () => {
    const open = handlers['vault:open']!;
    handlers['vault:open'] = () => {
      for (const handler of listeners.get('vault:conflictDetected') ?? []) handler(conflict());
      return open();
    };
    await start();
    handlers['vault:open'] = open;
    expect(state().conflicts).toHaveLength(1);
    expect(dot()).toBe('error');
  });
});

describe('starting a sync', () => {
  it('on reconnect, and again while the server is not reachable yet', async () => {
    await start();
    report({ status: 'synced' });
    act(() => void window.dispatchEvent(new Event('offline')));
    expect(dot()).toBe('offline');

    onForceSync = () => {
      for (const handler of listeners.get('sync:statusChanged') ?? []) {
        handler({ status: 'error', detail: 'no route' });
      }
    };
    act(() => void window.dispatchEvent(new Event('online')));
    await settle();
    expect(forced()).toEqual([['sync:forceSync', false]]);
    expect(dot()).toBe('error');

    onForceSync = () => {
      for (const handler of listeners.get('sync:statusChanged') ?? []) handler({ status: 'synced' });
    };
    await act(() => vi.advanceTimersByTimeAsync(5_000));
    expect(forced()).toHaveLength(2);
    expect(dot()).toBe('synced');
    await act(() => vi.advanceTimersByTimeAsync(60_000));
    expect(forced()).toHaveLength(2);
  });

  const touch = (type: string, x: number, y: number, target: Element) => {
    const event = new Event(type, { bubbles: true });
    const point = { clientX: x, clientY: y };
    Object.assign(event, { touches: type === 'touchend' ? [] : [point], changedTouches: [point] });
    act(() => void target.dispatchEvent(event));
  };
  const drag = (target: Element, to: [number, number]) => {
    touch('touchstart', 100, 100, target);
    touch('touchmove', 100 + to[0] / 2, 100 + to[1] / 2, target);
    touch('touchmove', 100 + to[0], 100 + to[1], target);
    touch('touchend', 100 + to[0], 100 + to[1], target);
  };

  it('by pulling down the note list or a note, after saving', async () => {
    await start();
    await act(() => state().selectNote('a'));
    const flush = vi.spyOn(state(), 'flushPendingEdits');
    const row = find('note-row')!;
    drag(row, [5, 150]);
    await settle();
    expect(forced()).toEqual([['sync:forceSync', true]]);
    expect(flush).toHaveBeenCalled();
    drag(container.querySelector('.prose-editor')!, [0, 150]);
    await settle();
    expect(forced()).toHaveLength(2);
  });

  it('also while text was selected before, but not while selecting', async () => {
    await start();
    await act(() => state().selectNote('a'));
    const editor = container.querySelector('.prose-editor')!;
    const text = editor.querySelector('p')!.firstChild!;
    getSelection()!.setBaseAndExtent(text, 0, text, 2);
    drag(editor, [0, 150]);
    await settle();
    expect(forced()).toHaveLength(1);

    touch('touchstart', 100, 100, editor);
    getSelection()!.setBaseAndExtent(text, 0, text, 4);
    touch('touchmove', 100, 250, editor);
    touch('touchend', 100, 250, editor);
    await settle();
    expect(forced()).toHaveLength(1);
  });

  it('but not by scrolling, swiping or a short pull', async () => {
    await start();
    const row = find('note-row')!;
    drag(row, [0, 50]);
    drag(row, [150, 100]);
    drag(row, [0, -150]);
    const list = row.parentElement!;
    Object.defineProperty(list, 'scrollTop', { value: 40, configurable: true });
    drag(row, [0, 150]);
    await settle();
    expect(forced()).toEqual([]);
  });

  it('shows feedback while pulling and syncing', async () => {
    await start();
    let finish!: () => void;
    const original = handlers['sync:forceSync']!;
    handlers['sync:forceSync'] = () => new Promise<void>((resolve) => (finish = resolve));
    const row = find('note-row')!;
    touch('touchstart', 100, 100, row);
    touch('touchmove', 100, 150, row);
    expect(find('pull-to-sync')?.textContent).toBe('Pull to sync');
    touch('touchmove', 100, 200, row);
    expect(find('pull-to-sync')?.textContent).toBe('Release to sync');
    touch('touchend', 100, 200, row);
    await settle();
    expect(find('pull-to-sync')?.textContent).toBe('Syncing…');
    finish();
    await settle();
    handlers['sync:forceSync'] = original;
    expect(find('pull-to-sync')).toBeNull();
  });
});

describe('held deletions', () => {
  const held = { local: ['A.md', 'B.md'], remote: [] };
  beforeEach(async () => {
    await start();
    report({ status: 'error', detail: 'Sync is paused', heldDeletes: held });
  });

  it('are shown once by themselves and can be restored', async () => {
    expect(find('held-deletes')?.textContent).toContain('A.md');
    await click(find('sync-dot'));
    report({ status: 'syncing' });
    report({ status: 'error', detail: 'Sync is paused', heldDeletes: held });
    expect(find('sync-panel')).toBeNull();
    await click(find('sync-dot'));
    await click(find('held-restore'));
    expect(calls.at(-1)).toEqual(['sync:resolveHeldDeletes', 'restore', held]);
  });

  it('can be confirmed, with a second tap', async () => {
    await click(find('held-delete'));
    expect(calls.at(-1)![0]).not.toBe('sync:resolveHeldDeletes');
    expect(find('held-delete')?.textContent).toBe('Really delete 2 file(s) everywhere?');
    await click(find('held-delete'));
    expect(calls.at(-1)).toEqual(['sync:resolveHeldDeletes', 'delete', held]);
    report({ status: 'synced' });
    expect(find('held-deletes')).toBeNull();
  });
});

describe('the conflict banner', () => {
  it('opens the versions by a tap on its text', async () => {
    await start();
    emit('vault:conflictDetected', conflict());
    await act(() => state().selectNote('a'));
    await click([...find('conflict-banner')!.querySelectorAll('span')].at(-1));
    expect(find('conflict-resolver')).not.toBeNull();
  });
});

describe('merging a conflict', () => {
  beforeEach(async () => {
    await start();
    emit('vault:conflictDetected', conflict());
    await click(find('sync-dot'));
    await click(button('Conflict found'));
  });

  it('keeps other notes reachable and the merge text intact', async () => {
    expect(state().activeNoteId).toBe('a');
    typeMerge('half merged');
    const main = container.querySelector('main')!;
    expect(main.contains(find('conflict-resolver'))).toBe(true);

    await click(container.querySelectorAll<HTMLElement>('[data-testid="note-row"]')[1]);
    expect(state().activeNoteId).toBe('b');
    expect(find('conflict-resolver')).toBeNull();
    expect(container.querySelector('.ProseMirror')?.textContent).toBe('beta');

    await act(() => state().selectNote('a'));
    await click(button('Continue merging'));
    expect(mergeBox()?.value).toBe('half merged');
    await click(button('Mark as resolved'));
    expect(disk.get('A.md')).toBe('half merged');
    expect(state().conflicts).toEqual([]);
    expect(find('conflict-resolver')).toBeNull();
  });

  it('goes on when the note is moved to another folder', async () => {
    typeMerge('half merged');
    await act(() => state().moveNote('a', 'work'));
    await settle();
    emit('vault:conflictRemoved', 'A.copy.md');
    emit('vault:conflictDetected', { ...conflict('work/A.copy.md'), notePath: 'work/A.md' });
    expect(state().conflicts).toHaveLength(1);
    expect(mergeBox()?.value).toBe('half merged');
    await click(button('Mark as resolved'));
    expect(Object.fromEntries(disk)).toMatchObject({ 'work/A.md': 'half merged' });
    expect(disk.has('A.md')).toBe(false);
    expect(state().conflicts).toEqual([]);
  });

  it('survives a restart of the app', async () => {
    typeMerge('half merged');
    vi.resetModules();
    const fresh = await import('./mergeDrafts.js');
    expect(fresh.getMergeDraft('/vault', 'A.copy.md')).toMatchObject({ text: 'half merged' });
  });

  it('reports a version that arrives meanwhile, before and after resolving', async () => {
    typeMerge('merged');
    expect(find('merge-outdated')).toBeNull();
    disk.set('A.md', 'newer');
    emit('vault:fileChanged', { event: 'change', relativePath: 'A.md', selfWrite: false });
    await settle();
    expect(find('merge-outdated')).not.toBeNull();
    expect(mergeBox()?.value).toBe('merged');

    await click(button('Mark as resolved'));
    expect(disk.get('A.md')).toBe('merged');
    expect(disk.get('A.newer.md')).toBe('newer');
    expect(find('notice')?.textContent).toContain('newer version arrived');
    expect(state().conflicts.map((c) => c.conflictFilePath)).toEqual(['A.newer.md']);
    expect(dot()).toBe('error');
  });

  it('starts from the newer version if nothing was typed yet', async () => {
    disk.set('A.md', 'newer');
    emit('vault:fileChanged', { event: 'change', relativePath: 'A.md', selfWrite: false });
    await settle();
    expect(find('merge-outdated')).toBeNull();
    expect(mergeBox()?.value).toBe('newer');
  });

  it('keeps the text when the conflict copy disappears', async () => {
    typeMerge('merged');
    disk.delete('A.copy.md');
    emit('vault:conflictRemoved', 'A.copy.md');
    await settle();
    expect(find('merge-gone')).not.toBeNull();
    expect(mergeBox()?.value).toBe('merged');
    await click(button('Mark as resolved'));
    expect(disk.get('A.md')).toBe('merged');
  });

  it('shows an error and keeps the text when the result cannot be saved', async () => {
    typeMerge('merged');
    const original = handlers['sync:resolveConflict']!;
    handlers['sync:resolveConflict'] = () => {
      throw new Error('disk full');
    };
    await click(button('Mark as resolved'));
    handlers['sync:resolveConflict'] = original;
    expect(find('merge-error')?.textContent).toContain('disk full');
    expect(mergeBox()?.value).toBe('merged');
    expect(disk.get('A.md')).toBe('alpha');
  });

  it('never offers an empty result when a version cannot be read', async () => {
    act(() => state().setActiveConflict(null));
    const read = handlers['file:read']!;
    handlers['file:read'] = () => {
      throw new Error('EACCES');
    };
    act(() => state().setActiveConflict(conflict()));
    await settle();
    expect(mergeBox()).toBeNull();
    expect((button('Mark as resolved') as HTMLButtonElement).disabled).toBe(true);
    handlers['file:read'] = read;
    await click(button('Try again'));
    expect(mergeBox()?.value).toBe('alpha');
  });
});

describe('phone controls', () => {
  beforeEach(async () => {
    await start();
    await act(() => state().selectNote('a'));
  });

  it('open the search with a note open', async () => {
    await click(find('palette-toggle'));
    expect(find('palette-input')).not.toBeNull();
  });

  it('open and close the metadata panel, also from the graph', async () => {
    await click(find('note-menu-toggle'));
    await click(find('note-metadata'));
    expect(container.querySelector('input[placeholder="Add tag…"]')).not.toBeNull();
    await act(() => state().toggleGraph());
    await click(find('note-menu-toggle'));
    await click(find('note-metadata'));
    expect(container.querySelector('input[placeholder="Add tag…"]')).not.toBeNull();
    await click(find('metadata-scrim'));
    expect(container.querySelector('input[placeholder="Add tag…"]')).toBeNull();
  });

  it('delete the open note after a confirmation', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    await click(find('note-menu-toggle'));
    await click(find('note-delete'));
    expect(disk.has('A.md')).toBe(true);
    confirm.mockReturnValue(true);
    await act(() => state().openConflict(conflict()));
    await click(find('note-menu-toggle'));
    await click(find('note-delete'));
    expect(disk.has('A.md')).toBe(false);
    expect(state().activeNoteId).toBeNull();
    expect(find('conflict-resolver')).toBeNull();
  });
});

describe('export', () => {
  it.each([
    ['success', async () => 'vault.zip', 'Vault exported to vault.zip'],
    ['failure', async () => Promise.reject(new Error('disk full')), 'Export failed: disk full'],
  ])('reports %s', async (_name, result, text) => {
    await start();
    handlers['export:zip'] = result;
    await act(async () => void (await state().exportVault()));
    delete handlers['export:zip'];
    expect(find('notice')?.textContent).toContain(text);
  });
});
