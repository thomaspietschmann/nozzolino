import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import type { NoteRecord } from '@notes-app/common';
import { useStore } from './store.js';
import { createLinkedNote, getRelationshipTypes, matchTexts, suggestNotes } from './links.js';
import { NoteEditor } from './components/NoteEditor.js';
import { AddRelationshipDialog, openRelationshipDialog } from './components/AddRelationshipDialog.js';
import { WikilinkPeek } from './components/WikilinkPeek.js';

const record = (title: string, types: string[] = []): NoteRecord => ({
  id: `id-${title}`,
  path: `${title}.md`,
  title,
  emoji: null,
  tags: [],
  outlinks: types.map((relationshipType) => ({ targetTitle: 'X', relationshipType })),
  created: undefined,
  modified: new Date(0),
  bodyText: '',
});

const files: Record<string, string> = {};
const created: string[] = [];
/** Title that the main process gives a new note. */
let fileTitle = (title: string) => title;

let root: Root;
let host: HTMLElement;

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  Object.keys(files).forEach((path) => delete files[path]);
  created.length = 0;
  fileTitle = (title) => title;
  window.electronAPI = {
    invoke: (async (channel: string, arg: string) => {
      if (channel === 'file:read') return files[arg] ?? '';
      if (channel === 'file:create') {
        created.push(arg);
        return record(fileTitle(arg));
      }
      return null;
    }) as never,
    on: () => () => {},
    e2eVaultPath: null,
    platform: 'web',
  };
  Range.prototype.getClientRects = () => [new DOMRect(0, 0, 1, 1)] as unknown as DOMRectList;
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  useStore.setState({
    notes: [record('Open'), record('Beta', ['hosts']), record('Abe')],
    activeNoteId: 'id-Open',
    graphOpen: false,
  });
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
  window.innerWidth = 1024;
});

const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 0)));
const render = (content: string) =>
  act(() =>
    root.render(
      createElement(
        'div',
        null,
        createElement(WikilinkPeek),
        createElement(AddRelationshipDialog),
        createElement(NoteEditor, { content, noteId: 'id-Open' })
      )
    )
  );
const editorText = () => host.querySelector('.ProseMirror')!.textContent;
const $ = <T extends HTMLElement>(selector: string) => document.querySelector<T>(selector);

describe('suggestions', () => {
  it('ranks exact and leading matches first', () => {
    const texts = ['abe', 'Bees', 'be', 'x'];
    expect(matchTexts(texts, 'Be', (t) => t)).toEqual(['be', 'Bees', 'abe']);
    expect(suggestNotes([record('Abe'), record('a]b'), record('Beta')], 'be').map((s) => s.title)).toEqual([
      'Beta',
      'Abe',
    ]);
  });

  it('knows a relationship type as soon as a note uses it', () => {
    const types = () => getRelationshipTypes(useStore.getState().notes);
    expect(types()).toEqual(['hosts']);
    useStore.getState().upsertNoteRecord(record('New', ['client of', 'hosts']));
    expect(types()).toEqual(['client of', 'hosts']);
  });
});

describe('creating the target of a link', () => {
  it('stays in the note, creates once and follows another file name', async () => {
    fileTitle = () => 'a-b';
    render('[[a/b||hosts]]\n');
    await act(() => Promise.all([createLinkedNote('a/b'), createLinkedNote('a/b')]).then(() => {}));
    expect(created).toEqual(['a/b']);
    expect(useStore.getState().activeNoteId).toBe('id-Open');
    expect(editorText()).toBe('[[a-b||hosts]]');
    expect(host.querySelector('.wikilink--unresolved')).toBeNull();
  });

  it('tells the user when it fails', async () => {
    fileTitle = () => {
      throw new Error('EACCES');
    };
    await act(async () => void (await createLinkedNote('New')));
    expect(useStore.getState().notice).toEqual({ text: 'Could not create “New”: EACCES', isError: true });
  });

  it('opens it on request', async () => {
    render('[[New]]\n');
    await act(async () => void (await createLinkedNote('New', { open: true })));
    expect(useStore.getState().activeNoteId).toBe('id-New');
  });
});

describe('add relationship dialog', () => {
  const dialog = () => $('[role="dialog"]');
  const inputs = () => [...dialog()!.querySelectorAll('input')];
  const fill = (input: HTMLInputElement, value: string) =>
    act(() => {
      input.focus();
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
  const enter = (input: HTMLInputElement) =>
    act(() => {
      const event = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
      // Browsers submit the form unless the key was handled.
      if (input.dispatchEvent(event)) input.form!.requestSubmit();
    });

  it('completes the note and the type and inserts the link', async () => {
    render('');
    act(openRelationshipDialog);
    await settle();
    const [title, type] = inputs();
    expect(document.activeElement).toBe(title);
    fill(title!, 'be');
    enter(title!);
    expect(title!.value).toBe('Beta');
    expect(document.activeElement).toBe(type);
    fill(type!, 'client of');
    enter(type!);
    expect(dialog()).toBeNull();
    expect(editorText()).toBe('[[Beta||client of]]');
    expect(created).toEqual([]);
  });

  it('warns about a missing note and creates it with the link', async () => {
    render('');
    act(openRelationshipDialog);
    fill(inputs()[0]!, 'Nope');
    expect($('[role="dialog"] [role="status"]')!.textContent).toContain('No note called “Nope”');
    act(() => $<HTMLButtonElement>('button[type="submit"]')!.click());
    await settle();
    expect(editorText()).toBe('[[Nope]]');
    expect(created).toEqual(['Nope']);
  });

  it('stays open with a message where no link is possible', () => {
    render('```\nx\n```\n');
    act(openRelationshipDialog);
    fill(inputs()[0]!, 'Beta');
    act(() => $<HTMLButtonElement>('button[type="submit"]')!.click());
    expect($('[role="alert"]')!.textContent).toContain('not possible at the cursor');
    act(() => void dialog()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    expect(dialog()).toBeNull();
  });
});

describe('quick-peek', () => {
  const peek = () => $('[data-testid="wikilink-peek"]');
  const hover = async (x = 0) => {
    const link = host.querySelector('.wikilink')!;
    link.getBoundingClientRect = () => new DOMRect(x, 100, 40, 20);
    act(() => void link.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })));
    await settle();
  };

  beforeEach(() => {
    const filler = 'text '.repeat(100);
    files['Beta.md'] = `---\nid: b\n---\n# Head\n\n**bold** [[Abe]] [url](x.md)\n\n${filler}\n\nlast words\n`;
  });

  it('renders the whole note read-only', async () => {
    render('[[Beta]]\n');
    await hover();
    expect(peek()!.querySelector('h1')!.textContent).toBe('Head');
    expect(peek()!.querySelector('strong')!.textContent).toBe('bold');
    expect(peek()!.textContent).toContain('last words');
    expect(peek()!.textContent).not.toContain('id: b');
    expect(peek()!.querySelector('.ProseMirror')!.getAttribute('contenteditable')).toBe('false');
    const click = new MouseEvent('click', { bubbles: true, cancelable: true });
    peek()!.querySelector('a')!.dispatchEvent(click);
    expect(click.defaultPrevented).toBe(true);
    expect(document.querySelector('.ProseMirror')).toBe(host.querySelector('.ProseMirror'));
  });

  it.each([
    [400, 350],
    [400, 0],
    [1200, 1100],
  ])('stays inside a window of %i px', async (width, x) => {
    window.innerWidth = width;
    render('[[Beta]]\n');
    await hover(x);
    const left = parseFloat(peek()!.style.left);
    expect(left).toBeGreaterThanOrEqual(8);
    expect(left + parseFloat(peek()!.style.width)).toBeLessThanOrEqual(width - 8);
  });

  it('closes on a press outside, not inside', async () => {
    render('[[Beta]]\n');
    await hover();
    const press = (el: Element) => act(() => void el.dispatchEvent(new Event('pointerdown', { bubbles: true })));
    press(peek()!.querySelector('strong')!);
    expect(peek()).not.toBeNull();
    press(document.body);
    expect(peek()).toBeNull();
  });

  it('stays when the mouse goes from the link into the panel', async () => {
    render('[[Beta]]\n');
    await hover();
    vi.useFakeTimers();
    const leave = (relatedTarget: Element) =>
      act(() => {
        host
          .querySelector('.wikilink')!
          .dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget }));
        vi.advanceTimersByTime(600);
      });
    leave(peek()!);
    expect(peek()).not.toBeNull();
    leave(document.body);
    expect(peek()).toBeNull();
  });

  it('closes when another note is opened, also while it is loading', async () => {
    render('[[Beta]]\n');
    await hover();
    act(() => useStore.setState({ activeNoteId: 'id-Abe' }));
    expect(peek()).toBeNull();
    act(() => {
      host.querySelector('.wikilink')!.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
      useStore.setState({ activeNoteId: 'id-Open' });
    });
    await settle();
    expect(peek()).toBeNull();
  });

  it('opens on a long press; the next tap is a normal one', async () => {
    vi.useFakeTimers();
    render('[[Beta]]\n');
    const link = host.querySelector('.wikilink')!;
    const touch = (type: string) => {
      const event = new Event(type, { bubbles: true });
      Object.assign(event, { touches: [{ clientX: 5, clientY: 5 }] });
      act(() => void link.dispatchEvent(event));
    };
    touch('touchstart');
    await act(() => vi.advanceTimersByTimeAsync(460));
    touch('touchend');
    expect(peek()!.querySelector('h1')).not.toBeNull();
    await act(() => vi.advanceTimersByTimeAsync(1000));
    const click = new MouseEvent('click', { bubbles: true, cancelable: true });
    document.body.dispatchEvent(click);
    expect(click.defaultPrevented).toBe(false);
  });

  it('offers to create a missing note', async () => {
    render('[[Nope]]\n');
    await hover();
    expect(peek()!.textContent).toContain('No note called “Nope”');
    await act(async () => peek()!.querySelector('button')!.click());
    expect(created).toEqual(['Nope']);
    expect(host.querySelector('.wikilink--unresolved')).toBeNull();
  });
});
