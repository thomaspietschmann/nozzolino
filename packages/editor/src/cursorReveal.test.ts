import { afterEach, describe, expect, it } from 'vitest';
import { openEditor } from './test/openEditor.js';
import type { TestEditor } from './test/openEditor.js';
import { insertImages, insertLink, showMatch } from './index.js';
import { fromMarkdown } from './serialization/fromMarkdown.js';
import { toMarkdown } from './serialization/toMarkdown.js';

let editor: TestEditor;
afterEach(() => editor.close());

/** Every revealed attribute with the text of its element. */
function revealed(): string[] {
  const names = ['open', 'close', 'heading', 'quote'].map((n) => `data-reveal-${n}`);
  return [...editor.view.dom.querySelectorAll(names.map((n) => `[${n}]`).join())].flatMap((el) =>
    names
      .filter((n) => el.hasAttribute(n))
      .map((n) => `${n.slice(12)} ${el.getAttribute(n)} ${el.textContent}`),
  );
}

describe('Markdown syntax at the cursor', () => {
  it.each([
    ['a **bold** b\n', 'bol', ['open ** bold', 'close ** bold']],
    ['a _it_ b\n', 'i', ['open _ it', 'close _ it']],
    ['a `code` b\n', 'co', ['open ` code', 'close ` code']],
    ['a [text](x.pdf) b\n', 'te', ['open [ text', 'close ](x.pdf) text']],
    ['## Head\n', 'He', ['heading ## Head']],
    ['> quote\n>\n> more\n', 'mo', ['quote > more']],
    ['plain\n', 'pl', []],
  ])('%j', (markdown, cursor, expected) => {
    editor = openEditor(markdown);
    editor.cursorAfter(cursor);
    expect(revealed()).toEqual(expected);
    expect(editor.markdown()).toBe(markdown);
  });

  it('appears once around a mark that contains others, and together for equal ones', () => {
    editor = openEditor('x **a _b_ c** y [**zz**](u) end\n');
    editor.cursorAfter('a ');
    expect(revealed()).toEqual(['open ** a ', 'close **  c']);
    editor.cursorAfter('b');
    expect(revealed()).toEqual(['open ** a ', 'open _ b', 'close _ b', 'close **  c']);
    editor.cursorAfter('z');
    expect(revealed()).toEqual(['open [** zz', 'close **](u) zz']);
    editor.cursorAfter('y ');
    expect(revealed()).toEqual([]);
  });

  it('shortens long link destinations', () => {
    editor = openEditor(`[tt](https://example.com/${'a'.repeat(200)}/end)\n`);
    editor.cursorAfter('t');
    expect(revealed()[1]).toBe(`close ](https://example.com/…${'a'.repeat(16)}/end) tt`);
  });

  it('shows the list marker of the file, but keeps numbers and checkboxes', () => {
    const marker = () =>
      [...editor.view.dom.querySelectorAll('li')].map((li) => li.style.listStyleType);
    editor = openEditor('* one\n* two\n\n1. three\n\n- [ ] four\n');
    editor.cursorAfter('two');
    expect(marker()).toEqual(['', '"*  "', '', '']);
    editor.cursorAfter('three');
    expect(marker()).toEqual(['', '', '', '']);
    editor.cursorAfter('four');
    expect(marker()).toEqual(['', '', '', '']);
  });

  it('goes away when the cursor leaves', () => {
    editor = openEditor('# Head\n\ntext\n');
    editor.cursorAfter('He');
    editor.cursorAfter('te');
    expect(revealed()).toEqual([]);
  });
});

describe('showMatch', () => {
  const marked = () => editor.view.dom.querySelector('.search-match')?.textContent;

  it('marks the hit without selecting it, so that typing does not replace it', () => {
    editor = openEditor('One\n\nsome Zebra here\n');
    showMatch(editor.view, 'zebra');
    expect(marked()).toBe('Zebra');
    expect(editor.view.state.selection.empty).toBe(true);
    editor.type('x');
    expect(editor.markdown()).toBe('One\n\nsome xZebra here\n');
    expect(marked()).toBeUndefined();
  });
});

describe('inserting from a file picker', () => {
  it('stores images and shows them at the cursor', async () => {
    editor = openEditor('ab\n', { saveImage: async (_blob, ext) => `N/1.${ext}` });
    editor.cursorAfter('a');
    await insertImages(editor.view, [new File(['x'], 'photo', { type: 'image/jpeg' })]);
    expect(editor.markdown()).toBe('a![](N/1.jpeg)b\n');
  });

  it('reports an image that cannot be stored', async () => {
    editor = openEditor('ab\n', { saveImage: () => Promise.reject(new Error('full')) });
    const file = new File(['x'], 'photo', { type: 'image/png' });
    await expect(insertImages(editor.view, [file])).rejects.toThrow('full');
  });

  it('links a file, or the selected text to it', () => {
    editor = openEditor('ab\n\n```\ncode\n```\n');
    editor.cursorAfter('a');
    const run = () => insertLink('My file.pdf', '../My%20file.pdf')(editor.view.state, editor.view.dispatch);
    expect(run()).toBe(true);
    editor.type('!');
    expect(editor.markdown()).toContain('a[My file.pdf](../My%20file.pdf)!b\n');
    const end = editor.view.state.doc.child(0).nodeSize - 1;
    editor.select(end - 1, end);
    run();
    expect(editor.markdown()).toContain('![b](../My%20file.pdf)\n');
    editor.cursorAfter('cod');
    expect(run()).toBe(false);
  });

  it('keeps links to files of an Android device as they are', () => {
    editor = openEditor('');
    const link = '[a](content://com.android.externalstorage.documents/document/primary%3ADownload%2Fa%281%29.pdf)\n';
    expect(toMarkdown(fromMarkdown(link))).toBe(link);
  });
});
