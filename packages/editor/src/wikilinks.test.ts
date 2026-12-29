import { afterEach, describe, expect, it, vi } from 'vitest';
import { undo } from 'prosemirror-history';
import { insertWikilink, isLinkable, retitleWikilinks, showMarkdown, toMarkdown } from './index.js';
import type { CreateEditorStateOptions } from './index.js';
import { openEditor } from './test/openEditor.js';
import type { TestEditor } from './test/openEditor.js';

const NOTES = ['Beta', 'Bees', 'my_note_a', 'a]b'];
const TYPES = ['client of', 'hosts'];
const includes = (query: string) => (text: string) => text.toLowerCase().includes(query.toLowerCase());

let editor: TestEditor;
function open(content = '', options: CreateEditorStateOptions = {}) {
  editor = openEditor(content, {
    getSuggestions: (q) => NOTES.filter(includes(q)).map((title) => ({ title, emoji: null })),
    getTypeSuggestions: (q) => TYPES.filter(includes(q)),
    isResolved: (title) => NOTES.some((n) => n.toLowerCase() === title.toLowerCase()),
    onCreateNote: () => {},
    ...options,
  });
  editor.view.coordsAtPos = () => ({ left: 0, right: 0, top: 0, bottom: 0 });
}
afterEach(() => editor?.close());

const rows = () => [...document.querySelectorAll('.wikilink-dropdown__item')].map((el) => el.textContent);
const links = () => editor.view.dom.querySelectorAll('.wikilink');
const warning = () => document.querySelector<HTMLElement>('.wikilink-missing');

describe('a link typed in full', () => {
  it.each([
    ['[[Beta]]', '[[Beta]]\n'],
    ['[[Beta||hosts]]', '[[Beta||hosts]]\n'],
    ['x [[Beta||brand new]] y', 'x [[Beta||brand new]] y\n'],
    ['[[beta]]', '[[Beta]]\n'],
    ['[[my_note_a]]', '[[my_note_a]]\n'],
    ['[[Nope||a_b_c]]', '[[Nope||a_b_c]]\n'],
    ['[[Beta]] [[Bees]]', '[[Beta]] [[Bees]]\n'],
  ])('%s becomes a link', (typed, expected) => {
    open();
    editor.type(typed);
    expect(links().length).toBe(typed.split('[[').length - 1);
    expect(editor.markdown()).toBe(expected);
    expect(rows()).toEqual([]);
  });

  it('also when it is composed or pasted as a whole', () => {
    open();
    editor.view.dispatch(editor.view.state.tr.insertText('see [[Beta||hosts]]'));
    expect(editor.markdown()).toBe('see [[Beta||hosts]]\n');
  });

  it('not in code', () => {
    open('```\nx\n```\n\n`y`\n');
    editor.cursorAfter('x');
    editor.type('[[Beta]]');
    editor.cursorAfter('y');
    editor.type('[[Beta]]');
    expect(links()).toHaveLength(0);
    expect(rows()).toEqual([]);
  });

  it('leaves escaped brackets from the file alone', () => {
    const file = 'a \\[[not link]] b\n';
    open(file);
    editor.cursorAfter(' b');
    editor.type(' c');
    expect(editor.markdown()).toBe('a \\[[not link]] b c\n');
  });

  it('can be undone to the text', () => {
    open();
    editor.type('[[Beta]]');
    undo(editor.view.state, editor.view.dispatch);
    expect(links()).toHaveLength(0);
  });
});

describe('suggestions', () => {
  it.each(['Enter', 'Tab'])('%s accepts the title, || continues with the type', (accept) => {
    open('- item\n- \n');
    editor.cursorAfter('item');
    editor.type(' [[Be');
    expect(rows()).toEqual(['Beta', 'Bees', 'Create "Be"']);
    editor.press(accept);
    editor.type('||');
    expect(rows()).toEqual(TYPES);
    editor.type('cl');
    expect(rows()).toEqual(['client of', 'New type "cl"']);
    editor.press(accept);
    expect(editor.markdown()).toBe('- item [[Beta||client of]]\n-\n');
  });

  it('offers types right after a typed title, and new ones on the fly', () => {
    open();
    editor.type('[[Beta||');
    expect(rows()).toEqual(TYPES);
    editor.type('runs');
    expect(rows()).toEqual(['New type "runs"']);
    editor.press('Enter');
    expect(editor.markdown()).toBe('[[Beta||runs]]\n');
  });

  it('moves with the arrow keys and closes with Escape', () => {
    open();
    editor.type('[[Be');
    editor.press('ArrowDown');
    editor.press('Enter');
    expect(editor.markdown()).toBe('[[Bees]]\n');
    editor.type(' [[Be');
    editor.press('Escape');
    editor.type('t');
    expect(rows()).toEqual([]);
    editor.type('a]]');
    expect(editor.markdown()).toBe('[[Bees]] [[Beta]]\n');
  });

  it('follows deletions', () => {
    open();
    editor.type('[[Beta||');
    const { state } = editor.view;
    editor.view.dispatch(state.tr.delete(state.selection.from - 2, state.selection.from));
    expect(rows()).toEqual(['Beta']);
  });

  it('does not offer titles that cannot be linked', () => {
    open();
    editor.type('[[a');
    expect(rows()).not.toContain('a]b');
    expect(isLinkable('a]b')).toBe(false);
    expect(isLinkable('Beta', 'x]')).toBe(false);
    expect(isLinkable('[x')).toBe(false);
  });

  it.each<[string, () => void]>([
    ['Escape', () => void editor.press('Escape')],
    ['moving the cursor', () => editor.select(1, 1)],
    ['Enter without a type', () => void editor.press('Enter')],
  ])('%s in the type field keeps the link', (_name, leave) => {
    open('a [[Beta]] b\n', { getTypeSuggestions: () => [] });
    editor.select(4, 4);
    editor.type('||');
    expect(links()).toHaveLength(0);
    leave();
    expect(editor.markdown()).toBe('a [[Beta]] b\n');
  });

  it('keeps the whole typed type when the cursor was moved back', () => {
    open('', { getTypeSuggestions: () => [] });
    editor.type('[[Beta||runs');
    const { from } = editor.view.state.selection;
    editor.select(from - 2, from - 2);
    editor.select(1, 1);
    expect(editor.markdown()).toBe('[[Beta||runs]]\n');
  });
});

describe('links to missing notes', () => {
  it('Enter links without creating the note', () => {
    const onCreateNote = vi.fn();
    open('', { onCreateNote });
    editor.type('[[Nope');
    expect(rows()).toEqual(['Link to "Nope" (no such note)', 'Create "Nope"']);
    editor.press('Enter');
    expect(editor.markdown()).toBe('[[Nope]]\n');
    expect(onCreateNote).not.toHaveBeenCalled();
  });

  it('"Create" inserts the link and creates the note in the background', () => {
    const onCreateNote = vi.fn(() => expect(editor.markdown()).toBe('[[Nope]]\n'));
    open('', { onCreateNote });
    editor.type('[[Nope');
    editor.press('ArrowDown');
    editor.press('Enter');
    expect(onCreateNote).toHaveBeenCalledWith('Nope', { background: true });
  });

  it('warns behind the link and offers to create the note', () => {
    const onCreateNote = vi.fn();
    open('', { onCreateNote });
    editor.type('[[Beta]]');
    expect(warning()).toBeNull();
    editor.type(' [[Nope||hosts]]');
    expect(warning()!.textContent).toContain('No note called “Nope”');
    editor.press('Enter', { ctrlKey: true });
    warning()!.querySelector('button')!.click();
    expect(onCreateNote.mock.calls).toEqual([
      ['Nope', { background: true }],
      ['Nope', { background: true }],
    ]);
    expect(warning()).toBeNull();
    editor.type(' ');
    expect(warning()).toBeNull();
    expect(editor.markdown()).toBe('[[Beta]] [[Nope||hosts]]\n');
  });

  it('follows the name that the note got', () => {
    open('[[a/b||hosts]] **[[a/b]]** [[Beta]]\n');
    retitleWikilinks('a/b', 'a-b')(editor.view.state, editor.view.dispatch);
    expect(editor.markdown()).toBe('[[a-b||hosts]] **[[a-b]]** [[Beta]]\n');
  });
});

describe('insertWikilink', () => {
  const insert = (title: string, type: string | null = null) =>
    insertWikilink(title, type)(editor.view.state, editor.view.dispatch);

  it('inserts at the cursor and keeps selected text', () => {
    open('some text\n');
    editor.select(1, 5);
    expect(insert('Beta', 'client of')).toBe(true);
    expect(editor.markdown()).toBe('some[[Beta||client of]] text\n');
  });

  it('replaces the selected title', () => {
    open('ask beta now\n');
    editor.select(5, 9);
    insert('Beta');
    editor.type('!');
    expect(editor.markdown()).toBe('ask [[Beta]]! now\n');
  });

  it('refuses code and titles that are no link', () => {
    open('```\nx\n```\n');
    editor.cursorAfter('x');
    expect(insert('Beta')).toBe(false);
    editor.close();
    open('x\n');
    expect(insert('a]b')).toBe(false);
  });
});

describe('showing another version of the file', () => {
  const show = (markdown: string) => {
    showMarkdown(editor.view, markdown);
    expect(toMarkdown(editor.view.state.doc)).toBe(markdown);
  };

  it('keeps undo and the cursor when links change after a rename', () => {
    open('*  odd   list\n\n[[A]] alpha ![](A/1.png)\n\nend\n');
    editor.cursorAfter('alpha');
    editor.type(' typed');
    show('*  odd   list\n\n[[B]] alpha typed ![](B/1.png)\n\nend\n');
    editor.type('!');
    expect(editor.markdown()).toBe('*  odd   list\n\n[[B]] alpha typed! ![](B/1.png)\n\nend\n');
    undo(editor.view.state, editor.view.dispatch);
    undo(editor.view.state, editor.view.dispatch);
    expect(editor.markdown()).toBe('*  odd   list\n\n[[B]] alpha ![](B/1.png)\n\nend\n');
  });

  it.each([
    ['added blocks', 'a\n\nb\n', '# T\n\na\n\n- x\n- y\n\nb\n'],
    ['removed blocks', 'a\n\nb\n\nc\n', 'c\n'],
    ['only the formatting', '* a\n\n\n_b_\n', '- a\n\n*b*\n'],
    ['a table', '| a |\n| --- |\n| 1 |\n', '| a | b |\n| --- | --- |\n| 1 | 2 |\n\ntext\n'],
    ['everything', 'a\n', ''],
    ['line ends', 'a\n\nb\n', 'a\r\n\r\nb\r\n'],
  ])('takes over %s', (_name, before, after) => {
    open(before);
    show(after);
    show(before);
  });

  it('writes edits in the layout of the new version', () => {
    open('a\n\nb\n\nc\n');
    editor.cursorAfter('b');
    show('a\n\n\n\nb\n\n\n\nc\n');
    editor.type('!');
    expect(editor.markdown()).toBe('a\n\n\n\nb!\n\n\n\nc\n');
  });
});
