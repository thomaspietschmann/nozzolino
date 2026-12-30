import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { act, createElement } from 'react';
import type { ReactElement } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import type { NoteRecord } from '@notes-app/common';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const backlinkRequests = new Map<string, (backlinks: NoteRecord[]) => void>();
Object.assign(window, {
  electronAPI: {
    invoke: (channel: string, arg: string) =>
      channel === 'vault:getBacklinks'
        ? new Promise((resolve) => backlinkRequests.set(arg, resolve))
        : Promise.resolve([]),
    on: () => () => {},
    platform: 'darwin',
    e2eVaultPath: null,
  },
});

const { useStore } = await import('../store.js');
const { FileTree } = await import('./FileTree.js');
const { FrontmatterPanel } = await import('./FrontmatterPanel.js');

const note = (path: string, title = path): NoteRecord => ({
  id: path,
  path,
  title,
  emoji: null,
  tags: [],
  outlinks: [],
  modified: new Date(0),
  bodyText: '',
});

let root: Root;
let container: HTMLElement;
const render = (element: ReactElement) => act(async () => root.render(element));

beforeEach(() => {
  container = document.body.appendChild(document.createElement('div'));
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe('FileTree', () => {
  const rows = () => [...container.querySelectorAll('[data-testid="note-row"]')].map((r) => r.textContent);

  it('keeps a closed folder closed when a note changes, and opens new folders', async () => {
    await render(createElement(FileTree, { notes: [note('work/a.md')] }));
    expect(rows()).toEqual(['work/a.md']);

    await act(async () => container.querySelector<HTMLElement>('[data-testid="folder-row"]')!.click());
    expect(rows()).toEqual([]);

    await render(createElement(FileTree, { notes: [note('work/a.md', 'changed'), note('home/b.md')] }));
    expect(rows()).toEqual(['home/b.md']);
  });
});

describe('FrontmatterPanel', () => {
  it('ignores backlinks of the previous note that arrive late', async () => {
    useStore.setState({ notes: [note('one.md'), note('two.md')] });
    await render(createElement(FrontmatterPanel, { noteId: 'one.md' }));
    await render(createElement(FrontmatterPanel, { noteId: 'two.md' }));
    await act(async () => backlinkRequests.get('two.md')!([note('right.md')]));
    await act(async () => backlinkRequests.get('one.md')!([note('wrong.md')]));
    expect(container.textContent).toContain('right.md');
    expect(container.textContent).not.toContain('wrong.md');
  });
});
