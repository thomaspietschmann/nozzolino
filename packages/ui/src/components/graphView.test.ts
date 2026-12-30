import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import type cytoscape from 'cytoscape';
import type { NoteRecord, Outlink } from '@notes-app/common';

const graphs = vi.hoisted(() => [] as cytoscape.Core[]);

// jsdom has no canvas: run the real Cytoscape headless and keep the instances.
vi.mock('cytoscape', async (importOriginal) => {
  const original = (await importOriginal<{ default: typeof cytoscape }>()).default;
  const create = (options: cytoscape.CytoscapeOptions) => {
    const cy = original({ ...options, container: undefined, headless: true, styleEnabled: true });
    cy.zoom(1); // headless has no size to fit the layout into
    graphs.push(cy);
    return cy;
  };
  create.use = original.use;
  return { default: create };
});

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
const { GraphView } = await import('./GraphView.js');
const { goBack } = await import('../back.js');

const note = (title: string, outlinks: Outlink[] = []): NoteRecord => ({
  id: title,
  path: `${title}.md`,
  title,
  emoji: null,
  tags: [],
  outlinks,
  modified: new Date(0),
  bodyText: '',
});
const link = (targetTitle: string, relationshipType: string | null = null): Outlink => ({
  targetTitle,
  relationshipType,
});

// A -> B -> C -> D, E -> A, and the unconnected F
const notes = () => [
  note('A', [link('B', 'client of')]),
  note('B', [link('C', 'hosts')]),
  note('C', [link('D', 'hosts')]),
  note('D'),
  note('E', [link('A', 'references')]),
  note('F'),
];

let root: Root;
let container: HTMLElement;

const graph = () => graphs[graphs.length - 1]!;
const shown = () => graph().nodes().map((n) => n.id()).sort().join('');
const byTitle = (title: string) => container.querySelector<HTMLButtonElement>(`button[title="${title}"]`)!;
const text = (testId: string) => container.querySelector(`[data-testid="${testId}"]`)?.textContent ?? null;
const click = (el: HTMLElement) => act(async () => el.click());
const tap = (id: string) => act(async () => void graph().getElementById(id).emit('tap'));

function mount(activeNoteId: string | null) {
  useStore.setState({ notes: notes(), activeNoteId, activeNoteContent: null, isDirty: false, graphOpen: true });
  act(() => root.render(createElement(GraphView)));
}

/** A two-finger gesture that leaves the graph at `factor` times its current zoom. */
function pinch(factor: number) {
  act(() => {
    graph().zoom(graph().zoom() * factor);
    graph().emit('pinchzoom');
  });
  act(() => {
    container.querySelector('.relative > .absolute')!.dispatchEvent(new Event('touchend', { bubbles: true }));
  });
}

/** Types into a React-controlled input and presses Enter. */
function enter(input: HTMLInputElement, value: string) {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  act(() => void input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })));
}

beforeEach(() => {
  graphs.length = 0;
  container = document.body.appendChild(document.createElement('div'));
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe('depth', () => {
  it('expands and shrinks step by step', async () => {
    mount('A');
    expect(shown()).toBe('ABE');
    await click(byTitle('More depth'));
    expect(shown()).toBe('ABCE');
    await click(byTitle('More depth'));
    expect(shown()).toBe('ABCDE');
    expect(byTitle('More depth').disabled).toBe(true);
    await click(byTitle('Less depth'));
    expect(shown()).toBe('ABCE');
  });

  it('follows a pinch beyond the zoom range and leaves normal zooming alone', () => {
    mount('A');
    const built = graphs.length;
    pinch(1.3);
    pinch(0.8);
    expect(graphs.length).toBe(built);
    pinch(0.4);
    expect(shown()).toBe('ABCE');
    pinch(10);
    expect(shown()).toBe('ABE');
  });
});

describe('relationship types', () => {
  it('can be searched; Enter keeps only the matching edges', () => {
    mount(null);
    const input = container.querySelector<HTMLInputElement>('input[aria-label="Search relationship types"]')!;
    enter(input, 'CLIENT');
    expect(graph().edges().map((e) => e.data('label'))).toEqual(['client of']);
    expect(container.textContent).not.toContain('hosts');
    enter(input, '');
    expect(graph().edges()).toHaveLength(4);
  });
});

describe('clicking a node', () => {
  it('lists outgoing and incoming relationships', async () => {
    mount('A');
    expect(text('graph-relations')).toBeNull();
    await tap('A');
    expect(text('graph-outgoing')).toBe('Links to (1)B(client of)');
    expect(text('graph-incoming')).toBe('Referenced by (1)E(references)');
    await tap('B');
    expect(text('graph-outgoing')).toBe('Links to (1)C(hosts)');
    expect(useStore.getState().activeNoteId).toBe('B');
  });

  it('shows the note itself, without taking the focus', async () => {
    mount('A');
    await tap('B');
    expect(container.querySelector('[data-testid="graph-note"] .ProseMirror')?.textContent).toBe('body');
    expect(document.activeElement).toBe(document.body);
    // The panel first waits for a save that may be running.
    await act(async () => expect(goBack()).toBe(true));
    expect(text('graph-relations')).toBeNull();
  });
});

describe('when the space for the graph changes', () => {
  it('fits it again until the user has touched it', () => {
    mount('A');
    const fit = vi.spyOn(graph(), 'fit');
    act(() => void graph().emit('resize'));
    expect(fit).toHaveBeenCalledTimes(1);
    act(() => void graph().emit('tapstart'));
    act(() => void graph().emit('resize'));
    expect(fit).toHaveBeenCalledTimes(1);
  });
});

describe('the layout is kept', () => {
  it('when note content changes without touching what the graph shows', () => {
    mount('A');
    const built = graphs.length;
    graph().zoom(2);
    graph().pan({ x: 12, y: 34 });
    act(() => {
      useStore.setState((s) => ({
        notes: s.notes.map((n) =>
          n.id === 'B' ? { ...n, bodyText: 'edited', modified: new Date() }
            // A new link between notes outside the shown neighbourhood
            : n.id === 'F' ? { ...n, outlinks: [link('D')] } : n
        ),
      }));
    });
    expect(graphs.length).toBe(built);
    expect(graph().zoom()).toBe(2);
    expect(graph().pan()).toEqual({ x: 12, y: 34 });
    act(() => {
      useStore.setState((s) => ({
        notes: s.notes.map((n) => (n.id === 'F' ? { ...n, outlinks: [link('A')] } : n)),
      }));
    });
    expect(shown()).toBe('ABEF');
  });
});
