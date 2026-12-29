import { MarkdownParser } from 'prosemirror-markdown';
import type { ParseSpec } from 'prosemirror-markdown';
import type { Node } from 'prosemirror-model';
import { schema } from '../schema.js';
import { tokenize } from './tokenizer.js';
import type { Token } from './tokenizer.js';
import { setBlockSource, setDocSource } from './sourceMap.js';
import type { SourceLayout } from './sourceMap.js';

const cellAttrs = (tok: Token) => ({
  align: /text-align:\s*(\w+)/.exec(tok.attrGet('style') ?? '')?.[1] ?? null,
});

const tokenSpecs: Record<string, ParseSpec> = {
  paragraph: { block: 'paragraph' },
  blockquote: { block: 'blockquote' },
  heading: { block: 'heading', getAttrs: (tok) => ({ level: Number(tok.tag.slice(1)) }) },
  bullet_list: {
    block: 'bullet_list',
    getAttrs: (tok, tokens, i) => ({ bullet: tok.markup, tight: isTight(tokens, i) }),
  },
  ordered_list: {
    block: 'ordered_list',
    getAttrs: (tok, tokens, i) => ({
      order: Number(tok.attrGet('start') ?? 1),
      delimiter: tok.markup,
      tight: isTight(tokens, i),
    }),
  },
  list_item: {
    block: 'list_item',
    getAttrs: (tok) => ({ checked: (tok.meta as { checked: boolean } | null)?.checked ?? null }),
  },
  code_block: { block: 'code_block', noCloseToken: true },
  fence: {
    block: 'code_block',
    noCloseToken: true,
    getAttrs: (tok) => {
      const info = tok.info.trim();
      return {
        info,
        language: /^[^\s{:,]+/.exec(info)?.[0] ?? null,
        fence: tok.markup,
      };
    },
  },
  hr: { node: 'horizontal_rule', getAttrs: (tok) => ({ markup: tok.markup }) },
  html_block: { block: 'raw_block', noCloseToken: true },
  raw_block: { block: 'raw_block', noCloseToken: true },
  footnote_def: { block: 'footnote_def', getAttrs: (tok) => tok.meta as { label: string } },
  table: { block: 'table' },
  thead: { ignore: true },
  tbody: { ignore: true },
  tr: { block: 'table_row' },
  th: { block: 'table_header', getAttrs: cellAttrs },
  td: { block: 'table_cell', getAttrs: cellAttrs },

  softbreak: { node: 'soft_break' },
  hardbreak: { node: 'hard_break' },
  wikilink: {
    node: 'wikilink',
    getAttrs: (tok) => tok.meta as { title: string; relationshipType: string | null },
  },
  footnote_ref: { node: 'footnote_ref', getAttrs: (tok) => tok.meta as { label: string } },
  image: {
    node: 'image',
    getAttrs: (tok) => ({
      src: tok.attrGet('src') ?? '',
      title: tok.attrGet('title') || null,
      alt: tok.content || null,
    }),
  },
  em: { mark: 'em', getAttrs: (tok) => ({ markup: tok.markup }) },
  strong: { mark: 'strong', getAttrs: (tok) => ({ markup: tok.markup }) },
  s: { mark: 'strikethrough' },
  link: {
    mark: 'link',
    getAttrs: (tok) => ({ href: tok.attrGet('href') ?? '', title: tok.attrGet('title') || null }),
  },
  code_inline: { mark: 'code', noCloseToken: true },
  html_inline: { mark: 'raw_html', noCloseToken: true },
};

// Tokenizing happens up front; the parser only maps the tokens passed as env.
const tokenMapper = new MarkdownParser(
  schema,
  { parse: (_text: string, env: { tokens: Token[] }) => env.tokens } as unknown as MarkdownParser['tokenizer'],
  tokenSpecs,
);

/** Maps tokens to a document of our schema. */
export function tokensToDoc(tokens: Token[]): Node {
  return tokenMapper.parse('', { tokens });
}

/** A list is loose when a paragraph directly inside an item is not hidden. */
function isTight(tokens: Token[], open: number): boolean {
  const level = tokens[open]!.level;
  for (let i = open + 1; i < tokens.length && tokens[i]!.level > level; i++) {
    const token = tokens[i]!;
    if (token.type === 'paragraph_open' && token.level === level + 2 && !token.hidden) return false;
  }
  return true;
}

/** GFM drops the surplus cells of rows that are longer than the header. */
function losesCells(tokens: Token[], lines: string[]): boolean {
  if (tokens[0]?.type !== 'table_open') return false;
  const columns = tokens.filter((t) => t.type === 'th_open').length;
  return tokens.some((token) => {
    if (token.type !== 'tr_open' || !token.map) return false;
    const line = (lines[token.map[0]] ?? '')
      .replace(/\[\[[^\]|]+\|\|[^\]]+\]\]/g, 'x')
      .trim()
      .replace(/^\|/, '')
      .replace(/(^|[^\\])\|$/, '$1');
    return line.split(/(?<!\\)\|/).length > columns;
  });
}

/** Splits the token stream into one group per top-level block. */
function topLevelGroups(tokens: Token[]): Token[][] {
  const groups: Token[][] = [];
  let depth = 0;
  for (const token of tokens) {
    if (depth === 0) groups.push([]);
    groups[groups.length - 1]!.push(token);
    depth += token.nesting;
  }
  return groups;
}

function isUnclosedFence(token: Token, source: string): boolean {
  if (token.type !== 'fence') return false;
  const lines = source.split(/\r\n?|\n/);
  const last = lines[lines.length - 1]!.trim();
  const closed =
    lines.length > 1 &&
    last.length >= token.markup.length &&
    last === token.markup[0]!.repeat(last.length);
  return !closed;
}

/**
 * Parse a Markdown string into a ProseMirror document node.
 *
 * Every top-level block remembers its source text (see sourceMap.ts), so
 * `toMarkdown` returns unedited blocks unchanged. Blocks the schema cannot
 * represent become raw blocks that show and keep the source.
 *
 * A trailing empty paragraph is appended when the document does not already
 * end with one, ensuring there is always a text-insertion point below the
 * last block-level node (heading, code block, horizontal rule, etc.).
 */
export function fromMarkdown(markdown: string): Node {
  // Lines including their line endings, numbered like markdown-it's token maps.
  const lines = markdown.match(/[^\r\n]*(?:\r\n?|\n)|[^\r\n]+$/g) ?? [];
  const slice = (from: number, to: number) => lines.slice(from, to).join('');

  const crlf = markdown.match(/\r\n/g)?.length ?? 0;
  const layout: SourceLayout = {
    blocks: [],
    gaps: [],
    eol: crlf > 0 && crlf * 2 >= lines.length ? '\r\n' : '\n',
  };

  let line = 0;
  let gap = '';
  const addBlock = (node: Node | null, from: number, to: number, first?: Token) => {
    const source = slice(from, to);
    const text = source.replace(/(?:\r\n?|\n)$/, '');
    const block =
      node ?? schema.nodes.raw_block.create(null, schema.text(text.replace(/\r\n?/g, '\n')));
    const openEnded = first !== undefined && isUnclosedFence(first, text);
    layout.gaps.push(gap);
    setBlockSource(block, { layout, index: layout.blocks.length, text, openEnded });
    layout.blocks.push(block);
    gap = source.slice(text.length);
    line = to;
  };
  /** Moves to `target`. Skipped lines that are not blank were lost by the tokenizer. */
  const advanceTo = (target: number) => {
    while (line < target) {
      if (lines[line]!.trim() !== '') {
        let end = line + 1;
        while (end < target && lines[end]!.trim() !== '') end++;
        addBlock(null, line, end);
      } else {
        gap += lines[line]!;
        line++;
      }
    }
  };

  for (const group of topLevelGroups(tokenize(markdown))) {
    const first = group[0]!;
    if (!first.map) continue;
    const [from] = first.map;
    let to = Math.min(first.map[1], lines.length);
    while (to > from + 1 && lines[to - 1]!.trim() === '') to--;
    advanceTo(from);

    let node: Node | null = null;
    if (!losesCells(group, lines)) {
      try {
        const doc = tokensToDoc(group);
        if (doc.childCount === 1) node = doc.child(0);
      } catch {
        // Unknown token: fall through to a raw block.
      }
    }
    addBlock(node, from, to, first);
  }
  advanceTo(lines.length);
  layout.gaps.push(gap);

  const children = [...layout.blocks];
  if (children[children.length - 1]?.type !== schema.nodes.paragraph) {
    children.push(schema.nodes.paragraph.create());
  }
  const doc = schema.nodes.doc.create(null, children);
  setDocSource(doc, markdown);
  return doc;
}
