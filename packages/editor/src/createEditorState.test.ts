import { afterEach, describe, expect, it, vi } from 'vitest';
import { fromMarkdown, insertTable, refreshWikilinks } from './index.js';
import type { CreateEditorStateOptions } from './index.js';
import { openEditor } from './test/openEditor.js';
import type { TestEditor } from './test/openEditor.js';

const TABLE = '| a | b | c |\n| --- | --- | --- |\n| 1 | 2 | 3 |\n| 4 | 5 | 6 |\n';

let editor: TestEditor;
const open = (content: string, options?: CreateEditorStateOptions) => (editor = openEditor(content, options));
afterEach(() => editor?.close());

const button = (title: string) =>
  document.querySelector<HTMLButtonElement>(`.table-toolbar button[title="${title}"]`)!;
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

/** jsdom has neither DataTransfer nor ClipboardEvent payloads. */
function transferEvent(type: string, data: { text?: Record<string, string>; files?: File[] }) {
  const files = data.files ?? [];
  const transfer = {
    files,
    items: files.map((f) => ({ kind: 'file', type: f.type, getAsFile: () => f })),
    types: [...Object.keys(data.text ?? {}), ...(files.length ? ['Files'] : [])],
    getData: (format: string) => data.text?.[format] ?? '',
  };
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.assign(event, { clipboardData: transfer, dataTransfer: transfer, clientX: 0, clientY: 0 });
  return event;
}

describe('table editing', () => {
  it('inserts a table with a header row and puts the cursor into it', () => {
    open('');
    insertTable(2, 2)(editor.view.state, editor.view.dispatch);
    editor.type('x');
    expect(editor.markdown()).toBe('| x | |\n| --- | --- |\n| | |\n');
    expect(editor.view.state.doc.lastChild!.type.name).toBe('paragraph');
    expect(insertTable()(editor.view.state)).toBe(false);
  });

  it('does not replace text when a table is inserted', () => {
    open('before\n\nafter\n');
    editor.cursorAfter('before');
    insertTable(1, 1)(editor.view.state, editor.view.dispatch);
    expect(editor.markdown()).toBe('before\n\n| |\n| --- |\n\nafter\n');
  });

  it('turns a typed row into a table on Enter', () => {
    open('');
    editor.type('| Name | Age |');
    editor.press('Enter');
    editor.type('Tom');
    editor.press('Tab');
    editor.type('1');
    expect(editor.markdown()).toBe('| Name | Age |\n| --- | --- |\n| Tom | 1 |\n');
  });

  it.each([
    ['Insert row above', '| a | b | c |\n| --- | --- | --- |\n| | | |\n| 1 | 2 | 3 |\n| 4 | 5 | 6 |\n'],
    ['Insert row below', '| a | b | c |\n| --- | --- | --- |\n| 1 | 2 | 3 |\n| | | |\n| 4 | 5 | 6 |\n'],
    ['Delete row', '| a | b | c |\n| --- | --- | --- |\n| 4 | 5 | 6 |\n'],
    ['Insert column left', '| a | | b | c |\n| --- | --- | --- | --- |\n| 1 | | 2 | 3 |\n| 4 | | 5 | 6 |\n'],
    ['Insert column right', '| a | b | | c |\n| --- | --- | --- | --- |\n| 1 | 2 | | 3 |\n| 4 | 5 | | 6 |\n'],
    ['Delete column', '| a | c |\n| --- | --- |\n| 1 | 3 |\n| 4 | 6 |\n'],
    ['Align column right', '| a | b | c |\n| --- | ---: | --- |\n| 1 | 2 | 3 |\n| 4 | 5 | 6 |\n'],
    ['Delete table', ''],
  ])('toolbar: %s', (title, expected) => {
    open(TABLE);
    editor.cursorAfter('2');
    button(title).click();
    expect(editor.markdown()).toBe(expected);
  });

  it('shows the controls only while the cursor is in a table', () => {
    open(`text\n\n${TABLE}`);
    const controls = document.querySelector<HTMLElement>('.table-controls')!;
    expect(controls.hidden).toBe(true);
    editor.cursorAfter('2');
    expect(controls.hidden).toBe(false);
    editor.cursorAfter('text');
    expect(controls.hidden).toBe(true);
  });

  it('keeps one header row and column alignment when the header row is deleted', () => {
    open('| a | b |\n| :-: | --- |\n| 1 | 2 |\n| 3 | 4 |\n');
    editor.cursorAfter('a');
    button('Insert row below').click();
    expect(editor.view.state.doc.child(0).child(1).child(0).attrs['align']).toBe('center');
    editor.cursorAfter('a');
    button('Delete row').click();
    editor.cursorAfter('1');
    button('Delete row').click();
    expect(editor.view.state.doc.child(0).child(0).child(0).type.name).toBe('table_header');
  });

  it('Tab and Enter behind the last cell add a row', () => {
    open(TABLE);
    editor.cursorAfter('6');
    editor.press('Tab');
    editor.type('7');
    editor.press('Enter');
    editor.type('8');
    expect(editor.markdown()).toBe(`${TABLE}| 7 | | |\n| 8 | | |\n`);
  });

  it('Alt+Arrow does not merge cells', () => {
    const table = '| a | b |\n| --- | --- |\n| 1 | 2 |\n';
    editor = openEditor(table);
    editor.cursorAfter('2');
    editor.press('ArrowUp', { altKey: true });
    editor.press('ArrowDown', { altKey: true });
    expect(editor.markdown()).toBe(table);
  });

  it('Shift-Enter breaks the line inside the cell', () => {
    open(TABLE);
    editor.cursorAfter('2');
    editor.press('Enter', { shiftKey: true });
    editor.type('x');
    expect(editor.markdown()).toContain('| 1 | 2<br>x | 3 |');
  });

  describe('drag handles', () => {
    /** Lays the table out as a grid of 100 x 20 px cells. */
    function layOut() {
      const rows = [...editor.view.dom.querySelectorAll('tr')];
      rows.forEach((tr, y) =>
        [...tr.children].forEach((cell, x) => {
          cell.getBoundingClientRect = () => new DOMRect(x * 100, y * 20, 100, 20);
        }),
      );
    }
    function drag(axis: 'row' | 'column', from: number, to: number) {
      const grip = document.querySelectorAll(`.table-grip--${axis}`)[from]!;
      grip.setPointerCapture = () => {}; // Throws for made-up events, as no real pointer is down.
      const at = (i: number) =>
        axis === 'row' ? { clientX: 0, clientY: i * 20 + 10 } : { clientX: i * 100 + 50, clientY: 0 };
      grip.dispatchEvent(new MouseEvent('pointerdown', at(from)));
      grip.dispatchEvent(new MouseEvent('pointermove', at(to)));
      grip.dispatchEvent(new MouseEvent('pointerup', at(to)));
    }

    it.each([
      ['row', 1, 2, '| a | b | c |\n| --- | --- | --- |\n| 4 | 5 | 6 |\n| 1 | 2 | 3 |\n'],
      ['row', 2, 0, '| 4 | 5 | 6 |\n| --- | --- | --- |\n| a | b | c |\n| 1 | 2 | 3 |\n'],
      ['column', 0, 2, '| b | c | a |\n| --- | --- | --- |\n| 2 | 3 | 1 |\n| 5 | 6 | 4 |\n'],
      ['column', 2, 1, '| a | c | b |\n| --- | --- | --- |\n| 1 | 3 | 2 |\n| 4 | 6 | 5 |\n'],
    ] as const)('moves %s %i to %i', (axis, from, to, expected) => {
      open(TABLE);
      editor.cursorAfter('2');
      layOut();
      drag(axis, from, to);
      expect(editor.markdown()).toBe(expected);
    });

    it('selects the column on a plain click', () => {
      open(TABLE);
      editor.cursorAfter('2');
      layOut();
      drag('column', 1, 1);
      expect(editor.view.dom.querySelectorAll('.selectedCell')).toHaveLength(3);
      expect(editor.markdown()).toBe(TABLE);
    });
  });
});

describe('typed Markdown', () => {
  it.each([
    ['~~done~~ x', '~~done~~ x\n'],
    ['**bold** x', '**bold** x\n'],
    ['see [spec](files/a.pdf) x', 'see [spec](files/a.pdf) x\n'],
    ['![alt](a.png)', '![alt](a.png)\n'],
    ['- [ ] todo', '- [ ] todo\n'],
    ['- [x] done', '- [x] done\n'],
    ['Text[^1] x', 'Text[^1] x\n'],
    ['[^1]: note', '[^1]: note\n'],
    ['```js const a', '```js\nconst a\n```\n'],
    ['1 * 2 and a_b', '1 * 2 and a_b\n'],
  ])('%s', (typed, expected) => {
    open('');
    editor.type(typed);
    expect(editor.markdown()).toBe(expected);
  });

  it('keeps a wikilink inside text that becomes bold', () => {
    open('[[Note]] a\n');
    editor.select(1, 1);
    editor.type('**');
    editor.cursorAfter(' a');
    editor.type('**');
    expect(editor.markdown()).toBe('**[[Note]] a**\n');
  });

  it('continues a task list with an unchecked item', () => {
    open('- [x] a\n');
    editor.cursorAfter('a');
    editor.press('Enter');
    editor.type('b');
    expect(editor.markdown()).toBe('- [x] a\n- [ ] b\n');
  });

  it('toggles a task by clicking its checkbox', () => {
    open('- [ ] a\n- [ ] b\n');
    const boxes = () => editor.view.dom.querySelectorAll<HTMLInputElement>('input[type=checkbox]');
    boxes()[1]!.click();
    expect(editor.markdown()).toBe('- [ ] a\n- [x] b\n');
    expect(boxes()[1]!.checked).toBe(true);
    boxes()[1]!.click();
    expect(editor.markdown()).toBe('- [ ] a\n- [ ] b\n');
  });
});

describe('syntax highlighting', () => {
  const highlighted = () =>
    [...editor.view.dom.querySelectorAll('pre [class*=hljs]')].map((el) => [el.className, el.textContent]);

  it.each(['bash', 'java', 'rust', 'ruby', 'javascript', 'typescript', 'kotlin', 'js', 'ts'])(
    'colours %s loaded from a file',
    (language) => {
      open(`\`\`\`${language}\nif (x) return "a"\n\`\`\`\n`);
      expect(highlighted()).toContainEqual(['hljs-string', '"a"']);
    },
  );

  it('keeps offsets with nested scopes and quotes', () => {
    open("```js\nconst a = `x ${b} y`; // it's\nfunction f(x) { return 'q' }\n```\n");
    const tokens = highlighted();
    expect(tokens).toContainEqual(['hljs-keyword', 'const']);
    expect(tokens).toContainEqual(['hljs-subst', '${b}']);
    expect(tokens).toContainEqual(['hljs-comment', "// it's"]);
    expect(tokens).toContainEqual(['hljs-title function_', 'f']);
    expect(tokens).toContainEqual(['hljs-string', "'q'"]);
  });
});

describe('links', () => {
  it('opens a link on Ctrl+click and on tap, not on a plain click', () => {
    const openLink = vi.fn();
    open('[a](files/x%20y.pdf)\n', { openLink });
    // An affinity would need Selection.modify, which jsdom does not have.
    editor.view.posAtCoords = () => ({ pos: 1, inside: 0, affinity: 0 });
    const anchor = editor.view.dom.querySelector('a')!;
    const paragraph = editor.view.dom.querySelector('p')!;
    const fire = (target: Element, type: string, init: MouseEventInit = {}, pointerType = 'mouse') => {
      const event = new MouseEvent(type, { bubbles: true, cancelable: true, ...init });
      Object.assign(event, { pointerType });
      target.dispatchEvent(event);
      return event;
    };
    // The cursor redraws the link, so the browser may report the later events for the paragraph.
    const click = (init: MouseEventInit, later: Element) => {
      fire(anchor, 'mousedown', init);
      fire(later, 'mouseup', init);
      return fire(later, 'click', init);
    };
    expect(click({}, anchor).defaultPrevented).toBe(true);
    expect(openLink).not.toHaveBeenCalled();
    click({ ctrlKey: true }, anchor);
    expect(openLink).toHaveBeenCalledTimes(1);
    click({ ctrlKey: true }, paragraph);
    expect(openLink).toHaveBeenCalledTimes(2);
    expect(fire(anchor, 'click', {}, 'touch').defaultPrevented).toBe(true);
    expect(openLink.mock.calls).toEqual(Array(3).fill(['files/x%20y.pdf']));
  });

  it('links the selection when a URL is pasted over it', () => {
    open('see here\n');
    editor.select(5, 9);
    editor.view.dom.dispatchEvent(transferEvent('paste', { text: { 'text/plain': 'https://e.org/x' } }));
    expect(editor.markdown()).toBe('see [here](https://e.org/x)\n');
  });

  it('links a dropped file', async () => {
    const linkForFile = vi.fn(async () => '../My%20Files/a.pdf');
    open('', { linkForFile });
    editor.view.posAtCoords = () => ({ pos: 1, inside: 0, affinity: 1 });
    editor.view.dom.dispatchEvent(
      transferEvent('drop', { files: [new File([''], 'a.pdf', { type: 'application/pdf' })] }),
    );
    await flush();
    expect(editor.markdown()).toBe('[a.pdf](../My%20Files/a.pdf)\n');
  });
});

describe('images', () => {
  const png = () => new File(['x'], 'image.png', { type: 'image/png' });

  it('inserts a pasted image and shows it through the resolver', async () => {
    const resolveImageSrc = vi.fn(async () => 'data:image/png;base64,AA==');
    open('', { saveImage: async () => 'My%20Note/1.png', resolveImageSrc });
    editor.view.dom.dispatchEvent(transferEvent('paste', { files: [png()] }));
    await flush();
    await flush();
    expect(editor.markdown()).toBe('![](My%20Note/1.png)\n');
    expect(resolveImageSrc).toHaveBeenCalledWith('My%20Note/1.png');
    expect(editor.view.dom.querySelector('img:not(.ProseMirror-separator)')!.getAttribute('src')).toBe('data:image/png;base64,AA==');
  });

  it('marks images that cannot be found', async () => {
    open('![](gone.png)\n', { resolveImageSrc: async () => null });
    await flush();
    const img = editor.view.dom.querySelector<HTMLImageElement>('img.image--missing')!;
    expect(img.alt).toBe('gone.png');
  });

  it('prefers a copied table over the picture of it', () => {
    const saveImage = vi.fn(async () => 'x.png');
    open('', { saveImage });
    const html = '<table><tr><td>1</td><td>2</td></tr><tr><td>3</td><td>4</td></tr></table>';
    editor.view.dom.dispatchEvent(transferEvent('paste', { text: { 'text/html': html }, files: [png()] }));
    expect(saveImage).not.toHaveBeenCalled();
    expect(editor.markdown()).toBe('| 1 | 2 |\n| --- | --- |\n| 3 | 4 |\n');
  });
});

describe('wikilinks', () => {
  const link = () => editor.view.dom.querySelector('.wikilink')!;

  it('decides at click time whether to open or create the note', () => {
    const notes = new Set<string>();
    const onNavigate = vi.fn();
    const onCreateNote = vi.fn();
    open('[[New]]\n', { isResolved: (t) => notes.has(t), onNavigate, onCreateNote });
    const click = () =>
      editor.view.someProp('handleClickOn', (f) =>
        f(editor.view, 1, editor.view.state.doc.nodeAt(1)!, 1, new MouseEvent('click'), true),
      );
    click();
    expect(onCreateNote).toHaveBeenCalledWith('New');
    expect(onNavigate).not.toHaveBeenCalled();
    notes.add('New');
    click();
    expect(onNavigate).toHaveBeenCalledWith('New');
  });

  it('refreshes the unresolved style when the notes change', () => {
    const notes = new Set<string>();
    open('[[New]]\n', { isResolved: (t) => notes.has(t) });
    expect(link().classList.contains('wikilink--unresolved')).toBe(true);
    notes.add('New');
    refreshWikilinks(editor.view);
    expect(link().classList.contains('wikilink--unresolved')).toBe(false);
  });

  it('inserts the chosen suggestion on Enter behind another link', () => {
    open('[[A]] x\n', { getSuggestions: () => [{ title: 'Beta', emoji: null }] });
    editor.view.coordsAtPos = () => ({ left: 0, right: 0, top: 0, bottom: 0 });
    editor.cursorAfter(' x');
    editor.type(' [[Be');
    editor.press('Enter');
    expect(editor.markdown()).toBe('[[A]] x [[Beta]]\n');
  });
});

describe('copy and paste', () => {
  it.each(['- [x] a\n- b\n', '| a | b |\n| :---: | --- |\n| 1 | 2 |\n', 'a\nb [^1] <b>c</b>\n', '<p>\nraw\n</p>\n'])(
    'keeps %j when copied inside the editor',
    (markdown) => {
      open(markdown);
      const { doc } = editor.view.state;
      const { dom } = editor.view.serializeForClipboard(doc.slice(0, doc.content.size));
      const html = dom.innerHTML;
      editor.close();
      open('');
      editor.view.pasteHTML(html, transferEvent('paste', {}) as ClipboardEvent);
      expect(editor.markdown()).toBe(markdown);
    },
  );
});

it('parses the empty document', () => {
  expect(fromMarkdown('').childCount).toBe(1);
});
