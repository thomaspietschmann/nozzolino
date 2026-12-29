/** Component tests for the command palette snippets and the graph view (jsdom). */
import { describe, it, expect, vi, beforeAll, afterEach } from 'vitest';
import { act, createElement, type FunctionComponent } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { Core } from 'cytoscape';
import type { NoteRecord } from '@notes-app/common';

const instances = vi.hoisted(() => [] as unknown[]);

// Run the real Cytoscape headless (jsdom has no canvas) and keep the instances.
vi.mock('cytoscape', async (importOriginal) => {
  const real = (await importOriginal<{ default: typeof import('cytoscape') }>()).default;
  const factory = (options: object) => {
    const cy = real({ ...options, container: undefined, headless: true, styleEnabled: true });
    instances.push(cy);
    return cy;
  };
  return { default: Object.assign(factory, { use: real.use }) };
});

let useStore: typeof import('../store.js').useStore;
let GraphView: FunctionComponent;
let CommandPalette: FunctionComponent;
let AppShell: FunctionComponent;
let root: Root | null = null;
let host: HTMLDivElement;

beforeAll(async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  Object.assign(window, {
    electronAPI: {
      invoke: vi.fn().mockResolvedValue([]),
      on: () => () => {},
      platform: 'linux',
    },
  });
  ({ useStore } = await import('../store.js'));
  ({ GraphView } = await import('./GraphView.js'));
  ({ CommandPalette } = await import('./CommandPalette.js'));
  ({ AppShell } = await import('./AppShell.js'));
});

afterEach(() => {
  act(() => root?.unmount());
  host.remove();
  root = null;
  instances.length = 0;
});

function render(component: FunctionComponent): void {
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  act(() => root!.render(createElement(component)));
}

function note(id: string, ...links: string[]): NoteRecord {
  return {
    id,
    path: `${id}.md`,
    title: id,
    emoji: null,
    tags: [],
    outlinks: links.map((targetTitle) => ({ targetTitle, relationshipType: 'hosts' })),
    modified: new Date('2024-01-01'),
    bodyText: '',
  };
}

const graph = () => instances.at(-1) as Core;
const shownIds = () => graph().nodes().map((n) => n.id()).sort();
const labelOpacity = () => Number(graph().edges()[0]!.style('text-opacity'));

function openGraph(activeNoteId: string): void {
  useStore.setState({
    notes: [note('A', 'B'), note('B', 'C'), note('C', 'D'), note('D'), note('E', 'F'), note('F')],
    activeNoteId,
    graphOpen: true,
    selectNote: async (id: string) => useStore.setState({ activeNoteId: id }),
  });
  render(GraphView);
}

describe('GraphView', () => {
  it('adds one hop per tapped node and restarts when a note is opened elsewhere', async () => {
    openGraph('A');
    expect(shownIds()).toEqual(['A', 'B']);

    await act(async () => void graph().getElementById('B').emit('tap'));
    expect(shownIds()).toEqual(['A', 'B', 'C']);

    await act(async () => void graph().getElementById('C').emit('tap'));
    expect(shownIds()).toEqual(['A', 'B', 'C', 'D']);

    act(() => useStore.setState({ activeNoteId: 'E' }));
    expect(shownIds()).toEqual(['E', 'F']);
  });

  it('shows relationship names; the full view hides them when zoomed out', () => {
    openGraph('A');
    expect(graph().edges()[0]!.data('label')).toBe('hosts');
    expect(labelOpacity()).toBe(1);

    const toggle = [...host.querySelectorAll('button')].find((b) => b.textContent === 'Neighbours')!;
    act(() => toggle.click());
    act(() => void graph().zoom(0.5));
    expect(labelOpacity()).toBe(0);
    act(() => void graph().zoom(2));
    expect(labelOpacity()).toBe(1);
  });

  it('opens from the empty state as a full graph', () => {
    useStore.setState({
      notes: [note('A', 'B'), note('B')],
      activeNoteId: null,
      activeNoteContent: null,
      graphOpen: true,
    });
    render(AppShell);
    expect(shownIds()).toEqual(['A', 'B']);
  });

  it('stays open with its panel when a clicked node opens the first note', async () => {
    useStore.setState({
      notes: [note('A', 'B'), note('B')],
      activeNoteId: null,
      activeNoteContent: null,
      graphOpen: true,
      selectNote: async (id: string) => useStore.setState({ activeNoteId: id, activeNoteContent: 'text' }),
    });
    render(AppShell);
    await act(async () => void graph().getElementById('A').emit('tap'));
    expect(host.querySelector('[data-testid="graph-relations"]')).not.toBeNull();
    expect(host.textContent).toContain('Full graph');
  });

  it('can be opened from the mobile top bar', async () => {
    useStore.setState({ notes: [note('A')], activeNoteId: null, activeNoteContent: null, graphOpen: false });
    render(AppShell);
    await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="Graph view"]')!.click());
    expect(shownIds()).toEqual(['A']);
  });
});

describe('CommandPalette snippets', () => {
  it('renders note text as text with a single bare <mark>', () => {
    vi.useFakeTimers();
    const before = 'if a < b then <mark onmouseover="alert(1)">x</mark> ';
    useStore.setState({
      notes: [note('A')],
      searchOpen: true,
      searchQuery: '',
      runSearch: () => [
        { noteId: 'A', title: 'A', score: 1, snippet: { before, match: 'hit', after: ' > d' } },
      ],
    });
    render(CommandPalette);
    act(() => useStore.setState({ searchQuery: 'hit' }));
    act(() => void vi.advanceTimersByTime(500));
    vi.useRealTimers();

    const marks = host.querySelectorAll('mark');
    expect(marks).toHaveLength(1);
    expect(marks[0]!.attributes).toHaveLength(0);
    expect(marks[0]!.textContent).toBe('hit');
    expect(marks[0]!.parentElement!.textContent).toBe(`${before}hit > d`);
  });
});
