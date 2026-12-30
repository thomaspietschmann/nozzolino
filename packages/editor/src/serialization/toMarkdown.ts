import { MarkdownSerializerState } from 'prosemirror-markdown';
import type { MarkdownSerializer } from 'prosemirror-markdown';
import type { Mark, Node } from 'prosemirror-model';
import { TableMap } from 'prosemirror-tables';
import { schema } from '../schema.js';
import { tokenize } from './tokenizer.js';
import type { MarkdownEnv, Token } from './tokenizer.js';
import { tokensToDoc } from './fromMarkdown.js';
import { getBlockSource, getDocSource } from './sourceMap.js';
import type { BlockSource } from './sourceMap.js';

type NodeSerializers = MarkdownSerializer['nodes'];
type MarkSerializers = MarkdownSerializer['marks'];
type InlineContext = 'paragraph' | 'task' | 'heading' | 'cell';

// ─── Link destinations ───────────────────────────────────────────────────────

function hasBalancedParens(text: string): boolean {
  let depth = 0;
  for (const ch of text) {
    if (ch === '(') depth++;
    if (ch === ')' && --depth < 0) return false;
  }
  return depth === 0;
}

function destination(href: string): string {
  const escaped = href
    .replace(/\\(?=[!-/:-@[-`{-~])/g, '\\\\')
    .replace(/&(?=#?\w+;)/g, '&amp;')
    .replace(/[\r\n]+/g, '%0A');
  if (/[\s\x00-\x1f\x7f]|^</.test(escaped) || !hasBalancedParens(escaped)) {
    return `<${escaped.replace(/[<>]/g, '\\$&')}>`;
  }
  return escaped;
}

function linkTail(href: string, title: string | null): string {
  const quoted = title ? ` "${title.replace(/["\\]/g, '\\$&')}"` : '';
  return `](${destination(href)}${quoted})`;
}

/** `alt` holds Markdown source; it is only escaped when it would not survive as such. */
function altText(alt: string): string {
  const image = tokenize(`![${alt}](x)`)[1]?.children ?? [];
  if (image.length === 1 && image[0]!.type === 'image' && image[0]!.content === alt) return alt;
  return alt.replace(/[[\]\\`]/g, '\\$&').replace(/\s*\n\s*/g, ' ');
}

// ─── Inline content ──────────────────────────────────────────────────────────

/** `_` cannot open or close emphasis inside a word; fall back to `*` there. */
function emphasis(mark: Mark, parent: Node, start: number, end: number): string {
  const markup = mark.attrs['markup'] as string;
  if (!markup.startsWith('_')) return markup;
  // Only plain text touches the delimiter; anything else starts with punctuation.
  const touches = (index: number, inside: Node, ch: (text: string) => string | undefined) => {
    const outside = parent.maybeChild(index);
    if (!outside?.isText || outside.marks.some((m) => !m.isInSet(inside.marks))) return false;
    return isWordCharacter(ch(outside.text!));
  };
  const inWord =
    touches(start - 1, parent.child(start), (text) => [...text].pop()) ||
    touches(end, parent.child(end - 1), (text) => text[0]);
  return inWord ? '*'.repeat(markup.length) : markup;
}

function isWordCharacter(ch: string | undefined): boolean {
  return ch !== undefined && !/[\s\p{P}\p{S}]/u.test(ch);
}

const emphasisSpec: MarkSerializers[string] = {
  open(state, mark, parent, index) {
    const { inline, openEmphasis } = state as State;
    let end = index;
    while (end < parent.childCount && mark.isInSet(parent.child(end).marks)) end++;
    const forced = mark.type.name === 'strong' ? '**' : inline.em;
    const own = inline.em ? forced! : emphasis(mark, parent, index, end);
    openEmphasis.push(own);
    return own;
  },
  // Marks are closed in reverse order; the delimiter has to match the opening one.
  close: (state) => (state as State).openEmphasis.pop()!,
  mixable: true,
  expelEnclosingWhitespace: true,
};

/** Backticks and padding in front of inline code; reversed behind it. */
function codeDelimiter(node: Node): string[] {
  const text = node.text ?? '';
  const runs = (text.match(/`+/g) ?? []).map((run) => run.length);
  let length = 1;
  while (runs.includes(length)) length++;
  // One space on both sides is dropped when reading.
  const padded = /^`|`$/.test(text) || (/^ .* $/s.test(text) && text.trim() !== '');
  return ['`'.repeat(length), padded ? ' ' : ''];
}

const marks: MarkSerializers = {
  em: emphasisSpec,
  strong: emphasisSpec,
  strikethrough: { open: '~~', close: '~~', mixable: true, expelEnclosingWhitespace: true },
  code: {
    open: (_state, _mark, parent, index) => codeDelimiter(parent.child(index)).join(''),
    close: (_state, _mark, parent, index) =>
      codeDelimiter(parent.child(index - 1)).reverse().join(''),
    escape: false,
  },
  raw_html: { open: '', close: '', escape: false },
  link: {
    open(state, mark, parent, index) {
      const { href, title } = mark.attrs as { href: string; title: string | null };
      const content = parent.child(index);
      const alone =
        index + 1 === parent.childCount || !mark.isInSet(parent.child(index + 1).marks);
      const autolink =
        !title &&
        /^[a-z][a-z0-9+.-]+:[^\s<>]*$/i.test(href) &&
        content.text === href &&
        content.marks[content.marks.length - 1] === mark &&
        alone;
      (state as State).inAutolink = autolink;
      return autolink ? '<' : '[';
    },
    close(state, mark) {
      const autolink = (state as State).inAutolink;
      (state as State).inAutolink = undefined;
      if (autolink) return '>';
      return linkTail(mark.attrs['href'] as string, mark.attrs['title'] as string | null);
    },
    mixable: true,
  },
};

function isMultiline(context: InlineContext): boolean {
  return context === 'paragraph' || context === 'task';
}

/** Ends the current source line; trailing spaces would turn into a hard break. */
function newline(state: State, prefix: string): void {
  state.rewrite((written) => written.replace(/[ \t]+$/, ''));
  state.write(`${prefix}\n`);
}

const EMPHASIS = ['em', 'strong', 'strikethrough'];

function hasMark(node: Node, name: string): boolean {
  return node.marks.some((mark) => mark.type.name === name);
}

/** Whether `neighbour` has emphasis that `node` is not part of. */
function emphasisEnds(node: Node, neighbour: Node | null): boolean {
  return !!neighbour?.marks.some((m) => EMPHASIS.includes(m.type.name) && !m.isInSet(node.marks));
}

const inlineNodes = {
  text(state: State, node: Node, parent: Node, index: number) {
    let text = node.text!;
    let tail = '';
    if (state.inline.letters && !hasMark(node, 'code') && !hasMark(node, 'raw_html')) {
      // `**a:**b` does not close: a delimiter between punctuation and a letter
      // only counts when the letter is written as a character reference.
      if (emphasisEnds(node, parent.maybeChild(index - 1))) {
        const first = String.fromCodePoint(text.codePointAt(0)!);
        const reference = state.reference(first);
        if (reference) {
          state.write(reference);
          text = text.slice(first.length);
        }
      }
      if (text && emphasisEnds(node, parent.maybeChild(index + 1))) {
        const last = [...text].pop()!;
        tail = state.reference(last);
        if (tail) text = text.slice(0, -last.length);
      }
    }
    if (text) state.text(text, !state.inAutolink);
    if (tail) state.write(tail);
  },
  soft_break(state: State) {
    if (isMultiline(state.inline.context)) newline(state, '');
    else state.write(' ');
  },
  hard_break(state: State) {
    if (isMultiline(state.inline.context)) newline(state, '\\');
    else state.write(state.inline.context === 'cell' ? '<br>' : ' ');
  },
  wikilink(state: State, node: Node) {
    const { title, relationshipType } = node.attrs as {
      title: string;
      relationshipType: string | null;
    };
    state.write(`[[${title}${relationshipType ? `||${relationshipType}` : ''}]]`);
  },
  footnote_ref(state: State, node: Node) {
    state.write(`[^${node.attrs['label'] as string}]`);
  },
  image(state: State, node: Node) {
    const { src, alt, title } = node.attrs as {
      src: string;
      alt: string | null;
      title: string | null;
    };
    state.write(`![${altText(alt ?? '')}${linkTail(src, title)}`);
  },
};

// ─── Block content ───────────────────────────────────────────────────────────

function marker(list: Node): string {
  return list.attrs[list.type.name === 'bullet_list' ? 'bullet' : 'delimiter'] as string;
}

const OTHER_MARKER: Record<string, string> = { '-': '*', '*': '-', '+': '-', '.': ')', ')': '.' };

/** Two lists in a row only stay separate when their markers differ. */
function listMarker(state: State, list: Node): string {
  const own = marker(list);
  const previous = state.previousList;
  return previous?.type === list.type.name && previous.marker === own ? OTHER_MARKER[own]! : own;
}

function serializeList(
  state: State,
  list: Node,
  used: string,
  indent: string,
  first: (index: number) => string,
  previous: Node | null,
): void {
  // Leaves out the blank line in front of a list nested in a tight list.
  if (state.inTightList && (!previous || canTouch(previous, list))) state.flushClose(1);
  const outerTight = state.inTightList;
  const tight = list.attrs['tight'] as boolean;
  state.inTightList = tight;
  list.forEach((item, _offset, i) => {
    if (i && tight) state.flushClose(1);
    const checked = item.attrs['checked'] as boolean | null;
    const box = checked === null ? '' : checked ? '[x] ' : '[ ] ';
    state.previousList = null;
    state.wrapBlock(indent, first(i) + box, list, () => state.render(item, list, i));
    // Empty item: drop the space behind the marker.
    state.rewrite((written) =>
      written.replace(/((?:^|\n)[ \t>]*(?:[-*+]|\d+[.)])(?: \[[ x]\])?) +$/, '$1'),
    );
  });
  state.inTightList = outerTight;
  state.previousList = { type: list.type.name, marker: used };
}

function fenced(state: State, node: Node): void {
  const info = codeInfo(node);
  const code = node.textContent;
  let fence = node.attrs['fence'] as string;
  if (info.includes('`')) fence = '~~~';
  const char = fence[0]!;
  const longest = (code.match(new RegExp(`${char}{3,}`, 'g')) ?? []).reduce(
    (max, run) => Math.max(max, run.length),
    0,
  );
  if (longest >= fence.length) fence = char.repeat(longest + 1);
  state.write(`${fence}${info}\n`);
  state.text(code, false);
  if (code) state.write('\n');
  state.write(fence);
  state.closeBlock(node);
}

/** The full info string, unless the language was changed in the editor. */
function codeInfo(node: Node): string {
  const { language, info } = node.attrs as { language: string | null; info: string };
  return language && !info.startsWith(language) ? language : info;
}

function textblock(context: InlineContext) {
  return (state: State, node: Node, parent: Node, index: number) => {
    const isFirstInItem = index === 0 && parent.type.name === 'list_item';
    const isTask = context === 'paragraph' && isFirstInItem && parent.attrs['checked'] !== null;
    let text = renderInline(node, isTask ? 'task' : context, state.inline.env);
    // A literal "[ ] " at the start of an item must not turn it into a task.
    if (
      context === 'paragraph' &&
      isFirstInItem &&
      parent.attrs['checked'] === null &&
      /^\[[ xX]\](\s|$)/.test(text)
    ) {
      text = `\\${text}`;
    }
    // `- --` would be a rule instead of an item with text.
    if (isFirstInItem && !isTask && /^([-*_])[ \t]*(?:\1[ \t]*)*(?:\n|$)/.test(text)) {
      const line = state.out.slice(state.out.lastIndexOf('\n') + 1) + text.split('\n')[0]!;
      if (/(?:^|\s)([-*_])(?:[ \t]*\1){2,}[ \t]*$/.test(line)) text = `\\${text}`;
    }
    if (context === 'heading') state.write(`${'#'.repeat(node.attrs['level'] as number)} `);
    if (text) state.text(text, false);
    if (text || context === 'heading') state.closeBlock(node);
  };
}

function tableRow(cells: string[]): string {
  return `| ${cells.join(' | ')} |`.replace(/ {2,}\|/g, ' |');
}

const blockNodes = {
  paragraph: textblock('paragraph'),
  heading: textblock('heading'),
  blockquote(state: State, node: Node) {
    state.wrapBlock('> ', null, node, () => state.renderContent(node));
  },
  horizontal_rule(state: State, node: Node) {
    // `- ---` would be a single rule instead of a list item with a rule in it.
    const line = state.out.slice(state.out.lastIndexOf('\n') + 1);
    const markup = node.attrs['markup'] as string;
    state.write(line.includes(markup[0]!) ? (line.includes('*') ? '---' : '***') : markup);
    state.closeBlock(node);
  },
  code_block: fenced,
  raw_block(state: State, node: Node) {
    if (!node.textContent) return;
    state.text(node.textContent, false);
    state.closeBlock(node);
  },
  footnote_def(state: State, node: Node) {
    state.wrapBlock('    ', `[^${node.attrs['label'] as string}]: `, node, () =>
      state.renderContent(node),
    );
  },
  bullet_list(state: State, node: Node, parent: Node, index: number) {
    const used = listMarker(state, node);
    serializeList(state, node, used, '  ', () => `${used} `, parent.maybeChild(index - 1));
  },
  ordered_list(state: State, node: Node, parent: Node, index: number) {
    const used = listMarker(state, node);
    const start = node.attrs['order'] as number;
    const width = String(start + node.childCount - 1).length + 2;
    const first = (i: number) => `${start + i}${used} `.padEnd(width);
    serializeList(state, node, used, ' '.repeat(width), first, parent.maybeChild(index - 1));
  },
  list_item(state: State, node: Node) {
    // Only text can stand behind a checkbox; other blocks go below it.
    let first = 0;
    while (first < node.childCount - 1 && isBlankParagraph(node.child(first))) first++;
    const { name } = node.child(first).type;
    if (node.attrs['checked'] !== null && name !== 'paragraph') {
      const canFollow = ['heading', 'code_block', 'blockquote'].includes(name);
      const blank = canFollow ? '' : `${state.delim.trimEnd()}\n`;
      state.rewrite((written) => `${written.trimEnd()}\n${blank}`);
    }
    state.renderContent(node);
  },
  table(state: State, node: Node) {
    const map = TableMap.get(node);
    const rows: string[] = [];
    for (let row = 0; row < map.height; row++) {
      const cells: string[] = [];
      for (let col = 0; col < map.width; col++) {
        const pos = map.map[row * map.width + col]!;
        const rect = map.findCell(pos);
        // Merged cells do not exist in GFM: content goes into the first one.
        const isOrigin = rect.left === col && rect.top === row;
        cells.push(isOrigin ? renderCell(node.nodeAt(pos)!, state.inline.env) : '');
      }
      rows.push(tableRow(cells));
      if (row === 0) rows.push(`| ${alignments(node, map).join(' | ')} |`);
    }
    state.text(rows.join('\n'), false);
    state.closeBlock(node);
  },
  // Rendered by `table`; only reached for fragments outside of a table.
  table_row(state: State, node: Node) {
    state.renderContent(node);
  },
  table_cell(state: State, node: Node) {
    state.renderContent(node);
  },
  table_header(state: State, node: Node) {
    state.renderContent(node);
  },
};

function alignments(table: Node, map: TableMap): string[] {
  return Array.from({ length: map.width }, (_, col) => {
    const align = table.nodeAt(map.map[col]!)?.attrs['align'] as string | null;
    if (align === 'center') return ':---:';
    if (align === 'right') return '---:';
    return align === 'left' ? ':---' : '---';
  });
}

function renderCell(cell: Node, env: MarkdownEnv): string {
  const lines: string[] = [];
  cell.forEach((paragraph) => {
    const text = renderInline(paragraph, 'cell', env);
    if (text) lines.push(text);
  });
  return lines.join('<br>').replace(/\s*\n\s*/g, ' ').replace(/\|/g, '\\|');
}

const nodes = { ...inlineNodes, ...blockNodes } as unknown as NodeSerializers;

// ─── Serializer state ────────────────────────────────────────────────────────

interface InlineOptions {
  context: InlineContext;
  /** Decides per escapable character (in output order) whether it is escaped. */
  escape: (index: number) => boolean;
  /** Character for all `em` marks; `strong` is then written with `**`. */
  em?: '*' | '_';
  /** Also offer the letters next to emphasis for escaping, see `text`. */
  letters?: boolean;
  env: MarkdownEnv;
}

// `out`, `flushClose` and friends are marked @internal in prosemirror-markdown
// and missing from its typings.
interface StateInternals {
  out: string;
  /** Collects the text of a textblock; it is added to `out` when the block is complete. */
  inlineContext: { text: string } | null;
  /** Whether `out` is empty or ends with a line break. */
  startOfLine: boolean;
  delim: string;
  inTightList: boolean;
  inAutolink: boolean | undefined;
  flushClose(size?: number): void;
  append(text: string): void;
}
const BaseState = MarkdownSerializerState as unknown as new (
  nodes: NodeSerializers,
  marks: MarkSerializers,
  options: object,
) => MarkdownSerializerState & StateInternals;

class State extends BaseState {
  escapable = 0;
  previousList: { type: string; marker: string } | null = null;
  openEmphasis: string[] = [];

  constructor(readonly inline: InlineOptions) {
    super(nodes, marks, {});
  }

  override render(node: Node, parent: Node, index: number): void {
    super.render(node, parent, index);
    const isList = node.type.name === 'bullet_list' || node.type.name === 'ordered_list';
    if (node.isBlock && !isList && !isBlankParagraph(node)) this.previousList = null;
  }

  /** The text of the current textblock so far, outside of one the whole output. */
  get written(): string {
    return this.inlineContext?.text ?? this.out;
  }

  /** Replaces what is `written`. */
  rewrite(change: (written: string) => string): void {
    if (this.inlineContext) {
      this.inlineContext.text = change(this.inlineContext.text);
      return;
    }
    this.out = change(this.out);
    this.startOfLine = this.out === '' || this.out.endsWith('\n');
  }

  /** Like the original, but blank lines do not get trailing whitespace. */
  override text(text: string, escape = true): void {
    text.split('\n').forEach((line, i, lines) => {
      const last = i === lines.length - 1;
      if (line === '' && !last && !this.inlineContext && this.startOfLine) {
        this.flushClose();
        this.append(`${this.delim.trimEnd()}\n`);
        return;
      }
      super.text(line, escape);
      if (!last) this.append('\n');
    });
  }

  /** Numeric character reference for a letter, or '' if it can stay as it is. */
  reference(ch: string): string {
    if (!isWordCharacter(ch) || !this.inline.escape(this.escapable++)) return '';
    return `&#${ch.codePointAt(0)!};`;
  }

  override esc(str: string): string {
    let out = '';
    for (let i = 0; i < str.length; i++) {
      const ch = str[i]!;
      const before = str.slice(0, i);
      const escapable =
        /[`*\\~[\]_<&|!#]/.test(ch) ||
        (/[-+>=]/.test(ch) && before.trim() === '') ||
        // `[^1]:` at the start of a line would define a footnote.
        (ch === ':' && i === 0 && /\[\^[^\]\s]+\]$/.test(this.written)) ||
        // A link text like `[^a](b)` would be read as a footnote reference.
        (ch === '^' && i === 0 && this.written.endsWith('[')) ||
        (/[.)]/.test(ch) && /^\s*\d+$/.test(before));
      if (escapable && this.inline.escape(this.escapable++)) out += '\\';
      out += ch;
    }
    return out;
  }
}

function isBlankParagraph(node: Node): boolean {
  return node.type.name === 'paragraph' && node.childCount === 0;
}

// ─── Minimal escaping ────────────────────────────────────────────────────────

/** Upper limit of attempts to leave out backslashes in one textblock. */
const MAX_ESCAPE_PROBES = 300;

/**
 * Renders a textblock with only those backslashes that are needed to read the
 * same content back. Whether one is needed is decided by parsing the result, so
 * syntax the editor does not know (`$a_b$`, `[[Title|alias]]`, …) stays as typed.
 */
function renderInline(block: Node, context: InlineContext, env: MarkdownEnv): string {
  const original = context === 'cell' ? block : withoutStrayBreaks(block);
  const node = normalizeMarks(original);
  const variants: [Node, Pick<InlineOptions, 'em' | 'letters'>][] = [
    [node, {}],
    [original, {}],
    [node, { em: '*' }],
    [node, { em: '*', letters: true }],
    [node, { em: '_', letters: true }],
    // Losing emphasis is better than leaving stray delimiters in the text.
    [normalizeMarks(withoutEmphasis(original)), {}],
  ];
  let fallback: string | undefined;
  for (const [content, options] of variants) {
    const text = renderMinimal(content, { ...options, context, env });
    if (text.survives) return text.text;
    fallback = text.text;
  }
  return fallback!;
}

function renderMinimal(
  node: Node,
  options: Omit<InlineOptions, 'escape'>,
): { text: string; survives: boolean } {
  const { context, env } = options;
  const attempt = (escape: (index: number) => boolean) => {
    const state = new State({ ...options, escape });
    state.renderInline(node);
    const text = state.out.replace(/^[ \t]+|[ \t]+$/g, '');
    return { text, escapable: state.escapable };
  };
  const expected = fingerprint(node, context);
  const survives = (text: string) => {
    const parsed = parseInline(text, context, env);
    return parsed !== null && fingerprint(parsed, context) === expected;
  };

  const plain = attempt(() => false);
  if (survives(plain.text)) return { text: plain.text, survives: true };

  const all = attempt(() => true);
  if (!survives(all.text)) return { text: all.text, survives: false };

  const needed = new Set(Array.from({ length: all.escapable }, (_, i) => i));
  let best = all.text;
  let probes = 0;
  const drop = (from: number, to: number) => {
    if (probes++ >= MAX_ESCAPE_PROBES) return;
    const { text } = attempt((i) => needed.has(i) && (i < from || i >= to));
    if (survives(text)) {
      for (let i = from; i < to; i++) needed.delete(i);
      best = text;
    } else if (to - from > 1) {
      // From the end, so that the opening character of a construct keeps its backslash.
      const middle = (from + to) >> 1;
      drop(middle, to);
      drop(from, middle);
    }
  };
  drop(0, all.escapable);
  return { text: best, survives: true };
}

/**
 * Drops line breaks that would leave a blank line: those at the end of a
 * paragraph, and a soft break at the start or right behind another break.
 */
function withoutStrayBreaks(node: Node): Node {
  const children: Node[] = [];
  let breaks: Node[] = [];
  node.forEach((child) => {
    const isSoft = child.type.name === 'soft_break';
    if (isSoft && (children.length === 0 || breaks.length > 0)) return;
    if (isSoft || child.type.name === 'hard_break' || (breaks.length > 0 && isSpace(child))) {
      breaks.push(child);
      return;
    }
    children.push(...breaks);
    breaks = [];
    children.push(child);
  });
  return node.type.create(node.attrs, children);
}

function withoutEmphasis(node: Node): Node {
  const children: Node[] = [];
  node.forEach((child) => {
    children.push(child.mark(child.marks.filter((m) => !EMPHASIS.includes(m.type.name))));
  });
  return node.type.create(node.attrs, children);
}

/**
 * Arranges marks the way Markdown can write them: of marks that start together
 * the longest is the outermost, and none starts or ends at a space or line break.
 */
function normalizeMarks(node: Node): Node {
  const pieces: Node[] = [];
  node.forEach((child) => {
    if (!child.isText || hasMark(child, 'code')) {
      // Links cannot be nested, and these are read like links.
      const isLink = child.type.name === 'wikilink' || child.type.name === 'footnote_ref';
      pieces.push(isLink ? child.mark(child.marks.filter((m) => m.type.name !== 'link')) : child);
      return;
    }
    const [, before, text, after] = /^(\s*)(.*?)(\s*)$/s.exec(child.text!)!;
    // An edited HTML tag may have become plain text.
    const isTag = !hasMark(child, 'raw_html') || isInlineHtml(text!);
    const marks = isTag ? child.marks : child.marks.filter((m) => m.type.name !== 'raw_html');
    for (const part of [before, text, after]) {
      if (part) pieces.push(schema.text(part, marks));
    }
  });
  const isUnescaped = (m: Mark) => m.type.name === 'code' || m.type.name === 'raw_html';

  const solid: { marks: readonly Mark[]; spaces: Node[] }[] = [];
  let spaces: Node[] = [];
  for (const piece of pieces) {
    if (isSpace(piece)) {
      spaces.push(piece);
      continue;
    }
    // Neighbours with `_a_*b*` are one run of emphasis; write it with one delimiter.
    const previous = solid[solid.length - 1]?.marks ?? [];
    const marks = piece.marks.map((mark) => {
      if (!EMPHASIS.includes(mark.type.name)) return mark;
      const isJoined = spaces.every((space) => mark.type.isInSet(space.marks));
      return (isJoined && mark.type.isInSet(previous)) || mark;
    });
    solid.push({ marks, spaces });
    spaces = [];
  }
  /** Whether a mark of the piece in front of `index` also covers the piece there. */
  const continues = (mark: Mark, index: number) => {
    const { marks, spaces: between } = solid[index]!;
    return mark.isInSet(marks) && between.every((space) => mark.type.isInSet(space.marks));
  };
  const runEnd = (mark: Mark, from: number) => {
    let end = from + 1;
    while (end < solid.length && continues(mark, end)) end++;
    return end;
  };
  const orders: Mark[][] = [];
  solid.forEach(({ marks }, i) => {
    const kept: Mark[] = [];
    for (const mark of orders[i - 1] ?? []) {
      if (isUnescaped(mark) || !continues(mark, i)) break;
      kept.push(mark);
    }
    // The serializer expects the marks with unescaped content last.
    const rank = (mark: Mark) => (isUnescaped(mark) ? -1 : runEnd(mark, i));
    const opened = marks.filter((mark) => !mark.isInSet(kept));
    orders.push([...kept, ...opened.sort((a, b) => rank(b) - rank(a))]);
  });

  let next = 0;
  const children = pieces.map((piece) => {
    if (!isSpace(piece)) return piece.mark(orders[next++]!);
    const before = orders[next - 1] ?? [];
    const after = orders[next] ?? [];
    let shared = 0;
    while (
      shared < before.length &&
      after[shared]?.eq(before[shared]!) &&
      !isUnescaped(before[shared]!) &&
      continues(before[shared]!, next)
    ) {
      shared++;
    }
    return piece.mark(before.slice(0, shared));
  });
  return node.type.create(node.attrs, children);
}

/** Line break or blank text; both cannot carry marks at the edge of a run. */
function isSpace(node: Node): boolean {
  if (node.isText) return !node.text!.trim() && !hasMark(node, 'code');
  return node.type.name === 'soft_break' || node.type.name === 'hard_break';
}

function isInlineHtml(text: string): boolean {
  const children = tokenize(`x${text}`)[1]?.children ?? [];
  return children[0]?.content === 'x' && children.slice(1).every((token) => token.type === 'html_inline' || token.type === 'hardbreak');
}

/** Parses the text of a single textblock; null when it reads as anything else. */
function parseInline(text: string, context: InlineContext, env: MarkdownEnv): Node | null {
  let tokens: Token[];
  if (context === 'cell') {
    // Through a real table, so that pipes and <br> behave as in one.
    tokens = tokenize(`| ${text.replace(/\|/g, '\\|')} |\n| --- |`, { ...env });
    const start = tokens.findIndex((t) => t.type === 'paragraph_open');
    if (tokens[0]?.type !== 'table_open' || start < 0) return null;
    tokens = tokens.slice(start, start + 3);
  } else if (context === 'task') {
    // Behind a checkbox nothing can start a block.
    tokens = tokenize(`- [ ] ${text.replace(/\n/g, '\n  ')}`, { ...env });
    if (tokens.length !== 7 || tokens[1]!.meta === null) return null;
    tokens = tokens.slice(2, 5);
  } else {
    tokens = tokenize(context === 'heading' ? `# ${text}` : text, { ...env });
  }
  if (tokens.length !== 3 || tokens[0]!.type !== `${context === 'heading' ? 'heading' : 'paragraph'}_open`) {
    return null;
  }
  return tokensToDoc(tokens).firstChild;
}

/**
 * Content of a textblock as a comparable string. Ignores what Markdown cannot
 * express: surrounding whitespace, marks on whitespace, the emphasis character.
 */
function fingerprint(node: Node, context: InlineContext): string {
  let out = '';
  node.forEach((child) => {
    const { name } = child.type;
    if (name === 'soft_break' && !isMultiline(context)) out += ' ';
    else if (name === 'hard_break' && context === 'heading') out += ' ';
    else if (name === 'soft_break' || name === 'hard_break') out += `\u0002${name}\u0002`;
    else {
      const key = child.marks
        .map((m) => `${m.type.name}${m.type.name === 'link' ? JSON.stringify(m.attrs) : ''}`)
        .sort()
        .join();
      const wrap = (text: string) => `\u0001${key}\u0001${text}`;
      if (child.isText) out += child.text!.replace(/\S/g, wrap);
      else out += wrap(`${name}${JSON.stringify(child.attrs)}`);
    }
  });
  return out
    .replace(/\s*(\u0002\w+\u0002)\s*/g, '$1')
    .replace(/(\u0002\w+\u0002)+$/, '')
    .trim();
}

// ─── Document ────────────────────────────────────────────────────────────────

interface Entry {
  node: Node;
  source: BlockSource | undefined;
  /** Position in the original file: known for unedited blocks, inferred for edited ones. */
  slot: number | null;
}

/** An edited block between two unedited ones takes the place of the original in between. */
function inferSlots(entries: Entry[]): void {
  const layout = entries.find((e) => e.source)?.source?.layout;
  if (!layout) return;
  for (const entry of entries) {
    if (entry.source?.layout === layout) entry.slot = entry.source.index;
  }
  for (let start = 0; start < entries.length; start++) {
    if (entries[start]!.slot !== null) continue;
    let end = start;
    while (end < entries.length && entries[end]!.slot === null) end++;
    const before = start === 0 ? -1 : entries[start - 1]!.slot!;
    const after = end === entries.length ? layout.blocks.length : entries[end]!.slot!;
    const run = entries.slice(start, end);
    const matches =
      after - before - 1 === run.length &&
      run.every((e, i) => layout.blocks[before + 1 + i]!.type === e.node.type);
    if (matches) run.forEach((e, i) => (e.slot = before + 1 + i));
    start = end;
  }
}

function startsWithText(list: Node): boolean {
  const block = list.firstChild!.firstChild!;
  if (block.type.name.endsWith('_list')) return startsWithText(block);
  return block.type.name !== 'paragraph' || block.textContent.trim() !== '';
}

/**
 * Whether `b` may follow `a` without a blank line although one of them was
 * edited. `source` is the text of `b` if it is written unchanged.
 */
function canTouch(a: Node, b: Node, source?: string): boolean {
  if (a.type.name === 'heading' || a.type.name === 'code_block') return true;
  if (b.type.name === 'heading' || b.type.name === 'code_block') {
    // Underlined headings and indented code would become part of the text above.
    return source === undefined || /^ {0,3}(?:#{1,6}(?:\s|$)|`{3}|~{3})/.test(source);
  }
  if (b.type.name === 'footnote_def') return true;
  if (!b.type.name.endsWith('_list')) return false;
  // Another list in front has a different marker.
  if (a.type.name.endsWith('_list')) return true;
  // Text would swallow an empty item and numbers other than 1.
  const isOne = b.type.name === 'bullet_list' || b.attrs['order'] === 1;
  return a.type.name === 'paragraph' && isOne && startsWithText(b);
}

/** Whether the original source would read differently behind its new predecessor. */
function clashes(source: string, previous: Entry): boolean {
  const { name } = previous.node.type;
  // An indented line would continue a list, footnote or indented code block.
  const continues = name.endsWith('_list') || name === 'footnote_def' || name === 'code_block';
  return continues && /^[ \t]/.test(source);
}

function isEmptyBlock(node: Node): boolean {
  return isBlankParagraph(node) || (node.type.name === 'raw_block' && node.childCount === 0);
}

/** Link reference definitions of the document, needed to judge a literal `[text]`. */
function referenceEnv(doc: Node): MarkdownEnv {
  const env: MarkdownEnv = {};
  doc.descendants((node) => {
    if (node.type.name === 'raw_block' && node.textContent.startsWith('[')) {
      tokenize(node.textContent, env);
    }
    return !node.isTextblock;
  });
  return env;
}

/**
 * Serialize a ProseMirror document node back to a Markdown string.
 *
 * Blocks that were not edited since `fromMarkdown` are returned byte for byte,
 * including the blank lines around them; edited blocks are written in the style
 * of the original (list markers, tightness, fences, emphasis characters).
 */
export function toMarkdown(doc: Node): string {
  const untouched = getDocSource(doc);
  if (untouched !== undefined) return untouched;

  const entries: Entry[] = [];
  doc.forEach((node) => {
    if (isEmptyBlock(node)) return;
    entries.push({ node, source: getBlockSource(node), slot: null });
  });
  if (entries.length === 0) return '';
  inferSlots(entries);

  const layout = entries.find((e) => e.source)?.source?.layout;
  const eol = layout?.eol ?? '\n';
  const env = referenceEnv(doc);
  let out = entries[0]!.slot === 0 ? layout!.gaps[0]! : '';
  let previousList: State['previousList'] = null;

  entries.forEach((entry, i) => {
    const { node, source, slot } = entry;
    const previous = entries[i - 1];
    const adjacent =
      previous !== undefined && slot !== null && previous.slot !== null && slot === previous.slot + 1;

    if (previous) {
      const gap = adjacent ? layout!.gaps[slot]! : null;
      const edited = !source || !previous.source;
      const usable =
        gap !== null && (!edited || /\n[^\S\n]*\r?\n/.test(gap) || canTouch(previous.node, node, source?.text));
      // The end of the previous block is not part of a gap that was cut off by the file end.
      out += usable && gap ? gap : eol + eol;
    }

    const verbatim =
      source !== undefined &&
      !(source.openEnded && i < entries.length - 1) &&
      !(previous && !adjacent && clashes(source.text, previous)) &&
      !(previousList?.type === node.type.name && previousList.marker === marker(node));
    if (verbatim) {
      out += source.text;
      previousList = node.type.name.endsWith('_list')
        ? { type: node.type.name, marker: marker(node) }
        : null;
    } else {
      const state = new State({ context: 'paragraph', escape: () => true, env });
      state.previousList = previousList;
      state.render(node, doc, i);
      out += eol === '\n' ? state.out : state.out.replace(/\n/g, eol);
      previousList = state.previousList;
    }
  });

  const last = entries[entries.length - 1]!;
  const isFileEnd = layout !== undefined && last.slot === layout.blocks.length - 1;
  return out + (isFileEnd ? layout.gaps[layout.gaps.length - 1]! : eol);
}
