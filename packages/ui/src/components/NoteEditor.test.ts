import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import type { NoteRecord } from '@notes-app/common';
import { useStore } from '../store.js';
import { insertTableInActiveEditor } from '../activeEditor.js';
import { NoteEditor } from './NoteEditor.js';

const record = (id: string, title: string): NoteRecord => ({
  id,
  path: `${title}.md`,
  title,
  emoji: null,
  tags: [],
  outlinks: [],
  created: undefined,
  modified: new Date(0),
  bodyText: '',
});

describe('NoteEditor', () => {
  const invoke = vi.fn(async (_channel: string, ..._args: unknown[]): Promise<unknown> => null);
  let root: Root;
  let host: HTMLElement;

  beforeEach(() => {
    (globalThis as Record<string, unknown>)['IS_REACT_ACT_ENVIRONMENT'] = true;
    window.electronAPI = { invoke: invoke as never, on: () => () => {}, e2eVaultPath: null, platform: 'web' };
    invoke.mockClear();
    host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
    useStore.setState({ notes: [record('a', 'A')], activeNoteId: 'a' });
  });
  afterEach(() => {
    act(() => root.unmount());
    host.remove();
  });

  const render = (content: string) =>
    act(() => root.render(createElement(NoteEditor, { content, noteId: 'a' })));

  it('knows notes that appear while the editor is open', () => {
    render('[[Late]]\n');
    const link = () => host.querySelector('.wikilink')!;
    expect(link().classList.contains('wikilink--unresolved')).toBe(true);
    act(() => useStore.getState().upsertNoteRecord(record('l', 'Late')));
    expect(link().classList.contains('wikilink--unresolved')).toBe(false);
  });

  it('opens links relative to the current path of the note', () => {
    render('[pdf](x.pdf) [note](Late.md)\n');
    const selectNote = vi.fn(async () => {});
    act(() => {
      useStore.setState({ selectNote });
      useStore.getState().upsertNoteRecord({ ...record('a', 'Renamed') });
      useStore.getState().upsertNoteRecord(record('l', 'Late'));
    });
    const [pdf, note] = [...host.querySelectorAll('a')];
    // Ctrl+click needs a layout; the tests of the editor package and the e2e tests cover it.
    const tap = () =>
      Object.assign(new MouseEvent('click', { bubbles: true, cancelable: true }), { pointerType: 'touch' });
    pdf!.dispatchEvent(tap());
    note!.dispatchEvent(tap());
    expect(invoke).toHaveBeenCalledWith('link:open', 'Renamed.md', 'x.pdf');
    expect(selectNote).toHaveBeenCalledWith('l');
  });

  it('inserts a table into the open note', () => {
    render('');
    act(() => insertTableInActiveEditor());
    expect(host.querySelectorAll('th')).toHaveLength(3);
  });
});
