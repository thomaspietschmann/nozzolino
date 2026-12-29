import { describe, it, expect } from 'vitest';
import { EditorState } from 'prosemirror-state';
import type { Node } from 'prosemirror-model';
import { schema } from '../schema.js';
import { fromMarkdown } from './fromMarkdown.js';
import { toMarkdown } from './toMarkdown.js';

/** Rebuilds the document from JSON, so no node carries its original source. */
const detached = (doc: Node) => schema.nodeFromJSON(doc.toJSON());
/** Output when every block has to be written by the serializer. */
const reserialize = (markdown: string) => toMarkdown(detached(fromMarkdown(markdown)));

/** Types `text` at the end of the first textblock that contains `needle`. */
function typeInto(doc: Node, needle: string, text: string): Node {
  let at = -1;
  doc.descendants((node, pos) => {
    if (at < 0 && node.isTextblock && node.textContent.includes(needle)) at = pos + node.nodeSize - 1;
  });
  if (at < 0) throw new Error(`not found: ${needle}`);
  return EditorState.create({ doc }).tr.insertText(text, at).doc;
}

// Written in the style the serializer produces, so even edited blocks are stable.
const CORPUS: Record<string, string> = {
  'dash list': '- a\n- b\n- c\n',
  'star list': '* a\n* b\n',
  'loose list': '- a\n\n- b\n',
  'nested list': '- a\n  - b\n    1. c\n    2. d\n- e\n',
  'ordered list with paren': '3) a\n4) b\n',
  'list with several blocks': '- a\n\n  more\n\n  ```js\n  x\n\n  y\n  ```\n\n- b\n',
  'item starting with a code block': '- ```js\n  x\n  ```\n- b\n',
  'adjacent lists': '- a\n\n* b\n',
  'task list': '- [ ] todo\n- [x] done **now**\n- plain\n',
  'empty items': '- a\n-\n- [ ]\n',
  'literal checkbox': '- \\[ ] no task\n',
  'soft breaks': 'line1\nline2 *em\nem*\nline3\n',
  'hard break': 'line1\\\nline2\n',
  'soft breaks in quote and list': '> a\n> b\n\n- c\n  d\n',
  'nested quotes': '> a\n>\n> > b\n>\n> - c\n',
  'fence language': '```js\nconst a = 1;\n```\n',
  'fence info': '```ts title="a b.ts" {1,3}\nx\n```\n',
  'tilde fence': '~~~\n```\nx\n```\n~~~\n',
  'long fence': '````md\n```js\nx\n```\n````\n',
  'empty fence': '```sh\n```\n',
  footnotes: 'Text[^1] and [^long-name].\n\n[^1]: The note.\n\n[^long-name]: First **bold**.\n\n    Second.\n',
  'one-word footnote': 'Text[^1].\n\n[^1]: word\n',
  strikethrough: 'hello ~~gone~~ world\n',
  'marks in marks': '~~a `b_c` d~~ **a *b* c** ***x***\n',
  underscores: '_a_ and __b__ and snake_case_word\n',
  rules: 'a\n\n***\n\nb\n\n---\n\nc\n',
  table: '| a | b |\n| --- | --- |\n| 1 | 2 |\n',
  'table alignment':
    '| a | b | c | d |\n| :--- | :---: | ---: | --- |\n| 1 | 2 | 3 | 4 |\n| 5 | | 7 | 8 |\n',
  'table content':
    '| **a** | `x\\|y` |\n| --- | --- |\n| [[A\\|\\|client of]] | p \\| q<br>r |\n| ~~s~~ [l](u) | [[B]] |\n',
  'table in list': '- a\n\n  | a | b |\n  | --- | --- |\n  | 1 | 2 |\n',
  wikilinks: 'See [[My Note]], **[[Bold]]** and [[Client||client of]].\n',
  'escaped wikilink': 'a \\[[not link]] b\n',
  'alias link': '[[Title|alias]] and ![[embed.png]]\n',
  links: '[a](b.md) [b](<x y.pdf> "t \\"q\\"") <https://e.org/a_b> [c](u(1).pdf) [d](http://e.org/?a=1&b=2)\n',
  images: '![](My%20Note/a%20b.png) ![al *t*](a.png "t") [![i](a.png)](b)\n',
  'raw path with spaces': '![](My Note/a.png) and [x](a b.pdf)\n',
  'inline html': 'Press <kbd>Ctrl_a_b</kbd> *now*<br/>x\n',
  'html block': '<details>\n<summary>S</summary>\n\nbody *x*\n\n</details>\n',
  'html comment': 'a\n\n<!-- a\n\nb -->\n\nc\n',
  'reference links': '[ref]: http://e.org "T"\n\ntext \\[ref]\n',
  math: '$$\na_1 = b_2 * c\n$$\n\nand $x_i$ here\n',
  callout: '> [!note] Title\n> text\n',
  'special characters': '2 * 3 < 4 & [x] ~5 a_b #tag 100% C:\\dir | pipe `code`\n',
  'escapes that matter': '\\*a* \\# \\`x` 1\\. \\<b> &amp;amp;\n',
  'line start escapes': '\\# a\n\n1\\. a\n\n\\- a\n\n\\> a\n\na\n\\---\n',
  headings: '# A\n\n### B `c` [[D]]\n\n# trailing \\#\n',
};

describe('round trip of unedited content', () => {
  it.each(Object.entries(CORPUS))('%s: untouched document is byte-identical', (_name, markdown) => {
    expect(toMarkdown(fromMarkdown(markdown))).toBe(markdown);
  });

  it.each(Object.entries(CORPUS))('%s: survives an edit elsewhere', (_name, markdown) => {
    const doc = fromMarkdown(`# Head\n\nedit me\n\n${markdown}`);
    expect(toMarkdown(typeInto(doc, 'edit me', '!'))).toBe(`# Head\n\nedit me!\n\n${markdown}`);
  });
});

describe('round trip through the serializer', () => {
  const skip = new Set(['escapes that matter', 'line start escapes']);
  it.each(Object.entries(CORPUS).filter(([name]) => !skip.has(name)))(
    '%s: is written back identically',
    (_name, markdown) => {
      expect(reserialize(markdown)).toBe(markdown);
    },
  );

  it.each(Object.entries(CORPUS))('%s: content is stable', (_name, markdown) => {
    const once = reserialize(markdown);
    expect(reserialize(once)).toBe(once);
    expect(fromMarkdown(once).toJSON()).toEqual(fromMarkdown(markdown).toJSON());
  });
});

describe('foreign formatting', () => {
  const FOREIGN = [
    '---',
    'Setext',
    '======',
    'directly below',
    '',
    '',
    '',
    '+   wide',
    '+   list',
    '',
    '1. one',
    '1. one again',
    '',
    '|a|b|',
    '|-|:-:|',
    '|1|2|',
    '',
    '    indented code',
    '',
    'see [ref][1] and [single]',
    '[1]: http://example.org',
    '',
    '[single]: <a b> "T"',
    '* * *',
    'hard  ',
    'break',
    '',
    '<div>',
    ' *raw*',
    '</div>',
    '',
    'end without newline',
  ].join('\n');

  it('is byte-identical when untouched', () => {
    expect(toMarkdown(fromMarkdown(FOREIGN))).toBe(FOREIGN);
  });

  it('only changes the edited block', () => {
    for (const needle of ['directly below', 'end without', 'indented code']) {
      const lines = toMarkdown(typeInto(fromMarkdown(FOREIGN), needle, ' X')).split('\n');
      const original = FOREIGN.split('\n');
      if (needle === 'indented code') continue;
      expect(lines.filter((l, i) => l !== original[i])).toHaveLength(1);
    }
  });

  it('keeps CRLF line endings, also in edited blocks', () => {
    const doc = fromMarkdown('# A\r\n\r\none\r\ntwo\r\n\r\nthree\r\n');
    expect(toMarkdown(doc)).toBe('# A\r\n\r\none\r\ntwo\r\n\r\nthree\r\n');
    expect(toMarkdown(typeInto(doc, 'one', '!'))).toBe('# A\r\n\r\none\r\ntwo!\r\n\r\nthree\r\n');
  });

  it('keeps table rows that are longer than the header', () => {
    const table = '| a | b |\n|---|---|\n| 1 | 2 | 3 |\n| [[T|alias]] | x |';
    const doc = fromMarkdown(`${table}\n\nx`);
    expect(doc.child(0).type.name).toBe('raw_block');
    expect(reserialize(`${table}\n\nx\n`)).toBe(`${table}\n\nx\n`);
  });

  it('keeps surplus cells of a table inside a list or quote', () => {
    const table = '| a | b |\n|---|---|\n| 1 | 2 | 3 |';
    const inList = `- edit\n\n  ${table.replace(/\n/g, '\n  ')}\n`;
    const inQuote = `> edit\n>\n> ${table.replace(/\n/g, '\n> ')}\n`;
    for (const markdown of [inList, inQuote]) {
      expect(toMarkdown(typeInto(fromMarkdown(markdown), 'edit', '!'))).toBe(
        markdown.replace('edit', 'edit!'),
      );
    }
  });

  it('closes an unclosed fence only when something follows', () => {
    const doc = fromMarkdown('```js\ncode\n\n');
    expect(toMarkdown(doc)).toBe('```js\ncode\n\n');
    const last = doc.content.size - 1;
    const edited = EditorState.create({ doc }).tr.insertText('after', last).doc;
    const out = toMarkdown(edited);
    expect(fromMarkdown(out).childCount).toBe(2);
    expect(out).toContain('```\n\nafter');
  });

  it('separates a moved list from the list in front of it', () => {
    const doc = fromMarkdown('- a\n\ntext\n\n- b\n');
    const moved = schema.nodes.doc.create(null, [doc.child(0), doc.child(2)]);
    expect(fromMarkdown(toMarkdown(moved)).childCount).toBe(3);
  });
});

describe('structure of parsed documents', () => {
  it('reads tables with alignment, inline content and escaped pipes', () => {
    const table = fromMarkdown('| a | b |\n|:-:|---|\n| [[A||T]] | x \\| y |\n').child(0);
    expect(table.type.name).toBe('table');
    expect(table.child(0).child(0).type.name).toBe('table_header');
    expect(table.child(1).child(0).attrs['align']).toBe('center');
    expect(table.child(1).child(0).firstChild!.firstChild!.attrs).toEqual({
      title: 'A',
      relationshipType: 'T',
    });
    expect(table.child(1).child(1).textContent).toBe('x | y');
  });

  it('reads the fence language', () => {
    expect(fromMarkdown('```ts title="x"\n```').child(0).attrs['language']).toBe('ts');
  });

  it('does not read wikilinks in code or escaped brackets', () => {
    const names: string[] = [];
    fromMarkdown('`[[A||B]]` \\[\\[C\\]\\]\n\n```\n[[D||E]]\n```').descendants((n) => {
      names.push(n.type.name);
      if (n.type.name === 'code_block') expect(n.textContent).toBe('[[D||E]]');
    });
    expect(names).not.toContain('wikilink');
  });

  it('has a serializer for every node and mark', () => {
    for (const type of Object.values(schema.nodes)) {
      if (type.isInline || ['doc', 'table_row', 'table_cell', 'table_header'].includes(type.name)) continue;
      const attrs = type.name === 'footnote_def' ? { label: '1' } : null;
      const node = type.createAndFill(attrs)!;
      expect(() => toMarkdown(schema.nodes.doc.create(null, node)), type.name).not.toThrow();
    }
    for (const type of Object.values(schema.marks)) {
      const attrs = type.name === 'link' ? { href: 'x' } : null;
      const doc = schema.nodes.doc.create(
        null,
        schema.nodes.paragraph.create(null, schema.text('x', [type.create(attrs)])),
      );
      expect(() => toMarkdown(doc), type.name).not.toThrow();
    }
  });
});

describe('content that needs care on save', () => {
  const paragraph = (...content: Node[]) =>
    schema.nodes.doc.create(null, schema.nodes.paragraph.create(null, content));

  it('does not turn leading spaces into a code block', () => {
    expect(toMarkdown(paragraph(schema.text('    x')))).toBe('x\n');
  });

  it('does not write _ emphasis inside a word', () => {
    const em = schema.marks.em.create({ markup: '_' });
    expect(toMarkdown(paragraph(schema.text('a'), schema.text('b', [em]), schema.text('c')))).toBe(
      'a*b*c\n',
    );
  });

  it('escapes literal text that would read as another construct', () => {
    for (const text of ['[^1]', '[[X]]', '<b>', '# x', '- x', '| a |', '![a](b)', '[a](b)', '*a*', 'x\\']) {
      const doc = paragraph(schema.text(text), schema.nodes.soft_break.create(), schema.text('z'));
      const back = fromMarkdown(toMarkdown(doc)).child(0);
      expect(back.type.name).toBe('paragraph');
      expect(back.toJSON()).toEqual(doc.child(0).toJSON());
    }
  });

  it('writes merged cells and several paragraphs per cell as a plain GFM table', () => {
    const p = (t: string) => schema.nodes.paragraph.create(null, schema.text(t));
    const { table, table_row: row, table_cell: cell } = schema.nodes;
    const doc = schema.nodes.doc.create(
      null,
      table.create(null, [
        row.create(null, cell.create({ colspan: 2 }, [p('a'), p('b')])),
        row.create(null, [cell.create(null, p('c')), cell.create(null, p('d'))]),
      ]),
    );
    expect(toMarkdown(doc)).toBe('| a<br>b | |\n| --- | --- |\n| c | d |\n');
  });
});

describe('edits that must not damage the file', () => {
  const { strong, link } = schema.marks;
  const apply = (markdown: string, edit: (state: EditorState) => EditorState | Node) => {
    const result = edit(EditorState.create({ doc: fromMarkdown(markdown) }));
    return toMarkdown(result instanceof EditorState ? result.doc : result);
  };
  const mark = (markdown: string, from: number, to: number, type = strong) =>
    apply(markdown, (s) => s.tr.addMark(from, to, type.create(type === link ? { href: 'x' } : null)).doc);

  it.each([
    // [source, from, to, result]
    ['a *b* c', 1, 4, '**a *b*** c'],
    ['*note* text', 1, 10, '***note* text**'],
    ['_note_', 2, 3, '_n**o**te_'],
    ['foo:bar', 1, 5, '**foo:**&#98;ar'],
    ['a\nb', 1, 3, '**a**\nb'],
    ['a $x_1$ \\*b*', 1, 2, '**a** $x_1$ \\*b*'],
  ])('makes part of %j bold', (source, from, to, expected) => {
    const output = mark(source, from, to);
    expect(output).toBe(`${expected}\n`);
    // Nothing of the delimiters may end up as text.
    expect(fromMarkdown(output).textContent).toBe(fromMarkdown(source).textContent);
  });

  it('writes matching delimiters around a link inside _emphasis_', () => {
    const output = mark('_ab_', 1, 2, link);
    expect(fromMarkdown(output).textContent).toBe('ab');
    expect(fromMarkdown(output).child(0).child(1).marks.map((m) => m.type.name)).toEqual(['em']);
  });

  it('splits a hard-wrapped paragraph at the end of a line without escaping the rest', () => {
    const output = apply('one\n*two* $a_b$\n', (s) => s.apply(s.tr.split(4)));
    expect(output).toBe('one\n\n*two* $a_b$\n');
  });

  it('keeps one paragraph when a line in its middle is emptied', () => {
    expect(apply('a\nb\nc\n', (s) => s.tr.delete(3, 4).doc)).toBe('a\nc\n');
  });

  it('keeps unknown syntax in a long paragraph with many special characters', () => {
    const unknown = '[[T|al]] $x_1$ '.repeat(20).trim();
    const output = apply(`x \\*a* ${unknown}\n`, (s) => s.tr.insertText('y', 1).doc);
    expect(output).toBe(`yx \\*a* ${unknown}\n`);
  });

  it('puts blocks other than text below the checkbox of a task', () => {
    const { heading, code_block: code } = schema.nodes;
    const asHeading = apply('- [ ] a\n', (s) => s.tr.setBlockType(3, 3, heading, { level: 2 }).doc);
    expect(asHeading).toBe('- [ ]\n  ## a\n');
    const asCode = apply('- [x] a\n', (s) => s.tr.setBlockType(3, 3, code).doc);
    expect(asCode).toBe('- [x]\n  ```\n  a\n  ```\n');
    expect(reserialize(asCode)).toBe(asCode);
    expect(fromMarkdown(asCode).child(0).child(0).attrs['checked']).toBe(true);
  });

  it('does not let text swallow a nested list', () => {
    const { bullet_list: ul, ordered_list: ol, list_item: li, paragraph: p, doc } = schema.nodes;
    const nested = [
      ul.create(null, li.create(null, p.create())),
      ol.create({ order: 5 }, li.create(null, p.create(null, schema.text('b')))),
    ];
    for (const list of nested) {
      const item = li.create(null, [p.create(null, schema.text('a')), list]);
      const back = fromMarkdown(toMarkdown(doc.create(null, ul.create(null, item))));
      expect(back.child(0).child(0).child(0).type.name).toBe('paragraph');
      expect(back.child(0).child(0).child(1).type.name).toBe(list.type.name);
    }
  });

  it('does not write list items that read as a rule', () => {
    const typed = apply('- a\n', (s) => s.tr.insertText('--', 3, 4).doc);
    expect(fromMarkdown(typed).textContent).toBe('--');
    expect(reserialize('* a\n* ---\n')).toBe('* a\n* ---\n');
    expect(fromMarkdown(reserialize('- a\n- ***\n')).child(0).childCount).toBe(2);
  });

  it('keeps lists and code blocks apart that move together', () => {
    const without = (markdown: string, index: number) =>
      apply(markdown, (s) => {
        const children: Node[] = [];
        s.doc.forEach((child, _offset, i) => i !== index && children.push(child));
        return schema.nodes.doc.create(null, children);
      });
    const count = (markdown: string) => fromMarkdown(markdown).childCount;
    expect(count(without('    a\n\n---\n\n    b\n\nx\n', 1))).toBe(3);
    expect(count(without('+ a\n\nx\n\n+ b\n\n- c\n\nx\n', 1))).toBe(4);
  });

  it('keeps an underlined heading below an edited list item', () => {
    const output = apply('+ a\n+\n\nx\n', (s) => s.tr.insertText('b', 7).doc);
    expect(output).toBe('+ a\n+ b\n\nx\n');
    const doc = fromMarkdown('+ *\n#tag\n---\n');
    let at = 0;
    doc.descendants((node, pos) => {
      if (!at && node.isTextblock) at = pos + 1;
    });
    const edited = toMarkdown(EditorState.create({ doc }).tr.insertText('b', at).doc);
    expect(fromMarkdown(edited).child(1).type.name).toBe('heading');
  });

  it('keeps a trailing <br> in a table cell and spaces in code', () => {
    expect(reserialize('| a<br> | b |\n| --- | --- |\n')).toBe('| a<br> | b |\n| --- | --- |\n');
    expect(reserialize('x ``  a  `` y\n')).toBe('x `  a  ` y\n');
  });
});
