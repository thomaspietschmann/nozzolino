import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import type { NoteRecord } from '@notes-app/common';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
Object.assign(window, {
  electronAPI: {
    invoke: async (channel: string) => (channel === 'file:read' ? 'body' : undefined),
    on: () => () => {},
    platform: 'darwin',
    e2eVaultPath: null,
  },
});

const { useStore } = await import('../store.js');
const { CommandPalette } = await import('./CommandPalette.js');

const note = (title: string, tags: string[] = [], bodyText = ''): NoteRecord => ({
  id: title,
  path: `${title}.md`,
  title,
  emoji: null,
  tags,
  outlinks: [],
  modified: new Date(0),
  bodyText,
});

let root: Root;
let container: HTMLElement;

const input = () => container.querySelector<HTMLInputElement>('[data-testid="palette-input"]')!;
const tagResults = () => container.querySelector('[data-testid="tag-results"]')?.textContent ?? null;
const advance = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
const press = (key: string) =>
  act(async () => void input().dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true })));

function type(value: string) {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input(), value);
    input().dispatchEvent(new Event('input', { bubbles: true }));
  });
}

beforeEach(async () => {
  vi.useFakeTimers();
  useStore.setState({ notes: [], activeNoteId: null, activeNoteContent: null, selectedTags: [], graphOpen: false });
  useStore.setState({
    notes: [
      note('Alpha', ['research']),
      note('Beta', ['research'], 'zebra stripes'),
      note('Gamma', [], 'all about research'),
      ...Array.from({ length: 14 }, (_, i) => note(`Log ${i}`, ['journal'])),
    ],
  });
  await advance(400); // search index
  container = document.body.appendChild(document.createElement('div'));
  root = createRoot(container);
  act(() => root.render(createElement(CommandPalette)));
  act(() => useStore.getState().setSearchOpen(true));
  await advance(1);
});

afterEach(() => {
  act(() => useStore.getState().setSearchOpen(false));
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
});

describe('search results', () => {
  it('appear 300 ms after the last keystroke', async () => {
    type('zebra');
    await advance(299);
    expect(container.querySelector('mark')).toBeNull();
    await advance(1);
    expect(container.querySelector('mark')?.textContent).toBe('zebra');
  });

  it('Enter does not wait for the delay', async () => {
    type('zebra');
    await press('Enter');
    await advance(1);
    expect(useStore.getState().activeNoteId).toBe('Beta');
  });
});

describe('tags', () => {
  it('lists the notes of a typed tag apart from the full-text hits', async () => {
    type('research');
    await advance(300);
    expect(tagResults()).toBe('Tags#research2 notesAlphaBeta');
    // Gamma only mentions the word: a full-text hit, not a tagged note.
    expect(container.textContent).toContain('all about research');
  });

  it('selecting the tag shows all its notes, from the keyboard too', async () => {
    type('#journal');
    await advance(300);
    await press('Enter'); // the tag row is first when the query names the tag
    await advance(300);
    expect(useStore.getState().selectedTags).toEqual(['journal']);
    expect(input().value).toBe('');
    for (let i = 0; i < 14; i++) expect(container.textContent).toContain(`Log ${i}`);
  });

  it('offers a partly typed tag after the other hits', async () => {
    type('resea');
    await advance(300);
    await press('Enter');
    await advance(1);
    expect(useStore.getState().activeNoteId).toBe('Gamma');
  });
});

describe('actions', () => {
  it('opens the graph view', async () => {
    const action = [...container.querySelectorAll('button')].find((b) => b.textContent?.includes('Open graph view'))!;
    await act(async () => void action.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })));
    expect(useStore.getState().graphOpen).toBe(true);
  });
});
