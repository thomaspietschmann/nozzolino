import { Schema } from 'prosemirror-model';
import { tableNodes } from 'prosemirror-tables';
import { wikilinkNodeSpec } from './plugins/wikilink.js';

const tableSchemaNodes = tableNodes({
  tableGroup: 'block',
  // GFM cells hold inline content only. Several paragraphs can still arrive by
  // pasting; they are joined with <br> on save.
  cellContent: 'paragraph+',
  cellAttributes: {
    align: {
      default: null,
      getFromDOM: (dom) => dom.style.textAlign || dom.getAttribute('align') || null,
      setDOMAttr: (value, attrs) => {
        if (value) attrs['style'] = `text-align: ${value as string}`;
      },
    },
  },
});

export const schema = new Schema({
  nodes: {
    doc: {
      content: 'block+',
    },

    paragraph: {
      group: 'block',
      content: 'inline*',
      parseDOM: [{ tag: 'p' }],
      toDOM() {
        return ['p', 0];
      },
    },

    blockquote: {
      group: 'block',
      content: 'block+',
      defining: true,
      parseDOM: [{ tag: 'blockquote' }],
      toDOM() {
        return ['blockquote', 0];
      },
    },

    horizontal_rule: {
      attrs: { markup: { default: '---' } },
      group: 'block',
      parseDOM: [{ tag: 'hr' }],
      toDOM() {
        return ['hr'];
      },
    },

    heading: {
      attrs: { level: { default: 1 } },
      content: 'inline*',
      group: 'block',
      defining: true,
      parseDOM: [1, 2, 3, 4, 5, 6].map((i) => ({
        tag: `h${i}`,
        attrs: { level: i },
      })),
      toDOM(node) {
        return [`h${node.attrs['level'] as number}`, 0];
      },
    },

    code_block: {
      attrs: {
        language: { default: null },
        // Complete info string of the fence, e.g. `ts title="a.ts"`.
        info: { default: '' },
        fence: { default: '```' },
      },
      content: 'text*',
      marks: '',
      group: 'block',
      code: true,
      defining: true,
      parseDOM: [
        {
          tag: 'pre',
          preserveWhitespace: 'full',
          getAttrs(dom) {
            const code = (dom as HTMLElement).querySelector('code');
            const lang = /(?:^|\s)language-(\S+)/.exec(code?.className ?? '')?.[1] ?? null;
            return { language: lang, info: lang ?? '' };
          },
        },
      ],
      toDOM(node) {
        const lang = node.attrs['language'] as string | null;
        return ['pre', ['code', lang ? { class: `language-${lang}` } : {}, 0]];
      },
    },

    // Markdown the editor has no visual form for (HTML blocks, link reference
    // definitions, …). Shown as source and written back verbatim.
    raw_block: {
      content: 'text*',
      marks: '',
      group: 'block',
      code: true,
      defining: true,
      parseDOM: [{ tag: 'pre[data-raw-markdown]', preserveWhitespace: 'full', priority: 60 }],
      toDOM() {
        return ['pre', { 'data-raw-markdown': '', class: 'raw-markdown' }, ['code', 0]];
      },
    },

    footnote_def: {
      attrs: { label: {} },
      content: 'block+',
      group: 'block',
      defining: true,
      parseDOM: [
        {
          tag: 'div[data-footnote-def]',
          getAttrs: (dom) => ({ label: (dom as HTMLElement).getAttribute('data-footnote-def') }),
        },
      ],
      toDOM(node) {
        return ['div', { 'data-footnote-def': node.attrs['label'] as string, class: 'footnote-def' }, 0];
      },
    },

    bullet_list: {
      attrs: { bullet: { default: '-' }, tight: { default: true } },
      group: 'block',
      content: 'list_item+',
      parseDOM: [{ tag: 'ul' }],
      toDOM() {
        return ['ul', 0];
      },
    },

    ordered_list: {
      attrs: { order: { default: 1 }, delimiter: { default: '.' }, tight: { default: true } },
      group: 'block',
      content: 'list_item+',
      parseDOM: [
        {
          tag: 'ol',
          getAttrs(dom) {
            return { order: parseInt((dom as HTMLElement).getAttribute('start') ?? '1', 10) };
          },
        },
      ],
      toDOM(node) {
        const order = node.attrs['order'] as number;
        return order === 1 ? ['ol', 0] : ['ol', { start: order }, 0];
      },
    },

    list_item: {
      // null: plain item; true/false: task item
      attrs: { checked: { default: null } },
      content: 'block+',
      defining: true,
      parseDOM: [
        {
          tag: 'li',
          getAttrs(dom) {
            const box = (dom as HTMLElement).querySelector<HTMLInputElement>(
              ':scope > input[type=checkbox], :scope > p:first-child > input[type=checkbox], :scope > label > input[type=checkbox]',
            );
            return { checked: box ? box.hasAttribute('checked') : null };
          },
          contentElement: (dom) =>
            (dom as HTMLElement).querySelector<HTMLElement>(':scope > .task-item__content') ??
            (dom as HTMLElement),
        },
      ],
      toDOM(node) {
        const checked = node.attrs['checked'] as boolean | null;
        if (checked === null) return ['li', 0];
        return [
          'li',
          { class: 'task-item' },
          ['label', { contenteditable: 'false' }, ['input', { type: 'checkbox', ...(checked ? { checked: '' } : {}) }]],
          ['div', { class: 'task-item__content' }, 0],
        ];
      },
    },

    text: {
      group: 'inline',
    },

    image: {
      inline: true,
      attrs: {
        src: {},
        alt: { default: null },
        title: { default: null },
      },
      group: 'inline',
      draggable: true,
      parseDOM: [
        {
          tag: 'img[src]',
          getAttrs(dom) {
            const el = dom as HTMLImageElement;
            return {
              src: el.getAttribute('src'),
              alt: el.getAttribute('alt'),
              title: el.getAttribute('title'),
            };
          },
        },
      ],
      toDOM(node) {
        const { src, alt, title } = node.attrs as {
          src: string;
          alt: string | null;
          title: string | null;
        };
        return ['img', { src, alt, title }];
      },
    },

    // A newline inside a paragraph of the source file.
    soft_break: {
      inline: true,
      group: 'inline',
      selectable: false,
      parseDOM: [{ tag: 'br[data-soft-break]', priority: 60 }],
      toDOM() {
        return ['br', { 'data-soft-break': '' }];
      },
    },

    footnote_ref: {
      attrs: { label: {} },
      inline: true,
      group: 'inline',
      atom: true,
      parseDOM: [
        {
          tag: 'sup[data-footnote-ref]',
          getAttrs: (dom) => ({ label: (dom as HTMLElement).getAttribute('data-footnote-ref') }),
        },
      ],
      toDOM(node) {
        const label = node.attrs['label'] as string;
        return ['sup', { 'data-footnote-ref': label, class: 'footnote-ref' }, `[${label}]`];
      },
    },

    hard_break: {
      inline: true,
      group: 'inline',
      selectable: false,
      parseDOM: [{ tag: 'br' }],
      toDOM() {
        return ['br'];
      },
    },

    ...wikilinkNodeSpec(),
    ...tableSchemaNodes,
  },

  marks: {
    link: {
      attrs: {
        href: {},
        title: { default: null },
      },
      inclusive: false,
      parseDOM: [
        {
          tag: 'a[href]',
          getAttrs(dom) {
            return {
              href: (dom as HTMLAnchorElement).getAttribute('href'),
              title: (dom as HTMLAnchorElement).getAttribute('title'),
            };
          },
        },
      ],
      toDOM(node) {
        const { href, title } = node.attrs as { href: string; title: string | null };
        return ['a', { href, title }];
      },
    },

    em: {
      attrs: { markup: { default: '*' } },
      parseDOM: [{ tag: 'i' }, { tag: 'em' }, { style: 'font-style=italic' }],
      toDOM() {
        return ['em', 0];
      },
    },

    strong: {
      attrs: { markup: { default: '**' } },
      parseDOM: [
        { tag: 'strong' },
        {
          tag: 'b',
          getAttrs: (dom) => (dom as HTMLElement).style.fontWeight !== 'normal' && null,
        },
        {
          style: 'font-weight',
          getAttrs: (v) => (/^(bold(er)?|[5-9]\d{2,})$/.test(v as string) ? null : false),
        },
      ],
      toDOM() {
        return ['strong', 0];
      },
    },

    strikethrough: {
      parseDOM: [{ tag: 's' }, { tag: 'del' }, { style: 'text-decoration=line-through' }],
      toDOM() {
        return ['s', 0];
      },
    },

    // `code` and `raw_html` stay last: the serializer only leaves the text of the
    // innermost mark unescaped.
    code: {
      excludes: 'code raw_html',
      parseDOM: [{ tag: 'code' }],
      toDOM() {
        return ['code', 0];
      },
    },

    // Inline HTML, kept as source text.
    raw_html: {
      inclusive: false,
      parseDOM: [{ tag: 'span[data-raw-html]' }],
      toDOM() {
        return ['span', { 'data-raw-html': '', class: 'raw-html' }, 0];
      },
    },
  },
});

export type AppSchema = typeof schema;
