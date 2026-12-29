import {
  MarkdownSerializerState,
  defaultMarkdownSerializer,
} from 'prosemirror-markdown';
import type { MarkdownSerializer } from 'prosemirror-markdown';
import type { Mark, Node } from 'prosemirror-model';
import { TableMap } from 'prosemirror-tables';
import { tokenize } from './tokenizer.js';
import type { MarkdownEnv, Token } from './tokenizer.js';
import { tokensToDoc } from './fromMarkdown.js';
import { getBlockSource, getDocSource } from './sourceMap.js';
import type { BlockSource } from './sourceMap.js';

type NodeSerializers = MarkdownSerializer['nodes'];
type MarkSerializers = MarkdownSerializer['marks'];
type InlineContext = 'paragraph' | 'heading' | 'cell';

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
  // eslint-disable-next-line no-control-regex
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
  const before = start > 0 ? parent.child(start - 1).text?.slice(-1) : undefined;
  const after = end < parent.childCount ? parent.child(end).text?.[0] : undefined;
  const inWord = (ch: string | undefined) => ch !== undefined && !/[\s\p{P}]/u.test(ch);
  return inWord(before) || inWord(after) ? '*'.repeat(markup.length) : markup;
}

const emphasisSpec: MarkSerializers[string] = {
  open(_state, mark, parent, index) {
    let end = index;
    while (end < parent.childCount && mark.isInSet(parent.child(end).marks)) end++;
    return emphasis(mark, parent, index, end);
  },
  close(_state, mark, parent, index) {
    let start = index;
    while (start > 0 && mark.isInSet(parent.child(start - 1).marks)) start--;
    return emphasis(mark, parent, start, index);
  },
  mixable: true,
  expelEnclosingWhitespace: true,
};

const marks: MarkSerializers = {
  em: emphasisSpec,
  strong: emphasisSpec,
  strikethrough: { open: '~~', close: '~~', mixable: true, expelEnclosingWhitespace: true },
  code: defaultMarkdownSerializer.marks['code']!,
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

/** Ends the current source line; trailing spaces would turn into a hard break. */
function newline(state: State, prefix: string): void {
  state.out = state.out.replace(/[ \t]+$/, '');
  state.write(`${prefix}\n`);
}

/** Breaks at the end of a paragraph have no Markdown form. */
function hasContentAfter(parent: Node, index: number): boolean {
  for (let i = index + 1; i < parent.childCount; i++) {
    const { name } = parent.child(i).type;
    if (name !== 'soft_break' && name !== 'hard_break') return true;
  }
  return false;
}

const inlineNodes = {
  text(state: State, node: Node) {
    state.text(node.text!, !state.inAutolink);
  },
  soft_break(state: State, _node: Node, parent: Node, index: number) {
    if (!hasContentAfter(parent, index)) return;
    if (state.inline.context === 'paragraph') newline(state, '');
    else state.write(' ');
  },
  hard_break(state: State, _node: Node, parent: Node, index: number) {
    if (!hasContentAfter(parent, index)) return;
    if (state.inline.context === 'paragraph') newline(state, '\\');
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
): void {
  // An unclosed list right in front is only separated by its marker.
  if (state.inTightList) state.flushClose(1);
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
    state.out = state.out.replace(/((?:^|\n)[ \t>]*(?:[-*+]|\d+[.)])(?: \[[ x]\])?) +$/, '$1');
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
    let text = renderInline(node, context, state.inline.env);
    // A literal "[ ] " at the start of an item must not turn it into a task.
    if (
      context === 'paragraph' &&
      index === 0 &&
      parent.type.name === 'list_item' &&
      parent.attrs['checked'] === null &&
      /^\[[ xX]\](\s|$)/.test(text)
    ) {
      text = `\\${text}`;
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
    state.write(node.attrs['markup'] as string);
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
  bullet_list(state: State, node: Node) {
    const used = listMarker(state, node);
    serializeList(state, node, used, '  ', () => `${used} `);
  },
  ordered_list(state: State, node: Node) {
    const used = listMarker(state, node);
    const start = node.attrs['order'] as number;
    const width = String(start + node.childCount - 1).length + 2;
    serializeList(state, node, used, ' '.repeat(width), (i) =>
      `${start + i}${used} `.padEnd(width),
    );
  },
  list_item(state: State, node: Node) {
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
  /** Decides per escapable character (in output order) whether it gets a backslash. */
  escape: (index: number) => boolean;
  env: MarkdownEnv;
}

// `out`, `flushClose` and friends are marked @internal in prosemirror-markdown
// and missing from its typings.
interface StateInternals {
  out: string;
  delim: string;
  inTightList: boolean;
  inAutolink: boolean | undefined;
  flushClose(size?: number): void;
  atBlank(): boolean;
}
const BaseState = MarkdownSerializerState as unknown as new (
  nodes: NodeSerializers,
  marks: MarkSerializers,
  options: object,
) => MarkdownSerializerState & StateInternals;

class State extends BaseState {
  escapable = 0;
  previousList: { type: string; marker: string } | null = null;

  constructor(readonly inline: InlineOptions) {
    super(nodes, marks, {});
  }

  override render(node: Node, parent: Node, index: number): void {
    super.render(node, parent, index);
    const isList = node.type.name === 'bullet_list' || node.type.name === 'ordered_list';
    if (node.isBlock && !isList && !isBlankParagraph(node)) this.previousList = null;
  }

  /** Like the original, but blank lines do not get trailing whitespace. */
  override text(text: string, escape = true): void {
    text.split('\n').forEach((line, i, lines) => {
      const last = i === lines.length - 1;
      if (line === '' && !last && this.atBlank()) {
        this.flushClose();
        this.out += `${this.delim.trimEnd()}\n`;
        return;
      }
      super.text(line, escape);
      if (!last) this.out += '\n';
    });
  }

  override esc(str: string): string {
    let out = '';
    for (let i = 0; i < str.length; i++) {
      const ch = str[i]!;
      const before = str.slice(0, i);
      const escapable =
        /[`*\\~[\]_<&|!#]/.test(ch) ||
        (/[-+>=]/.test(ch) && before.trim() === '') ||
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

/** More special characters than this are not probed one by one. */
const MAX_ESCAPE_PROBES = 60;

/**
 * Renders a textblock with only those backslashes that are needed to read the
 * same content back. Whether one is needed is decided by parsing the result, so
 * syntax the editor does not know (`$a_b$`, `[[Title|alias]]`, …) stays as typed.
 */
function renderInline(node: Node, context: InlineContext, env: MarkdownEnv): string {
  const attempt = (escape: (index: number) => boolean) => {
    const state = new State({ context, escape, env });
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
  if (plain.escapable === 0 || survives(plain.text)) return plain.text;

  const all = attempt(() => true);
  if (all.escapable > MAX_ESCAPE_PROBES || !survives(all.text)) return all.text;

  const needed = new Set(Array.from({ length: all.escapable }, (_, i) => i));
  let best = all.text;
  // From the end, so that the opening character of a construct keeps its backslash.
  for (const index of [...needed].reverse()) {
    needed.delete(index);
    const { text } = attempt((i) => needed.has(i));
    if (survives(text)) best = text;
    else needed.add(index);
  }
  return best;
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
    if (name === 'soft_break' && context !== 'paragraph') out += ' ';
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

/** Whether `b` may follow `a` without a blank line although one of them was edited. */
function canTouch(a: Node, b: Node): boolean {
  const types = [a.type.name, b.type.name];
  if (types.includes('heading') || types.includes('code_block')) return true;
  if (b.type.name === 'footnote_def') return true;
  return (
    a.type.name === 'paragraph' &&
    b.type.name.endsWith('_list') &&
    b.firstChild!.textContent.trim() !== ''
  );
}

/** Whether the original source would read differently behind its new predecessor. */
function clashes(source: string, node: Node, previous: Entry): boolean {
  const { name } = previous.node.type;
  const isList = name.endsWith('_list');
  if ((isList || name === 'footnote_def') && /^[ \t]/.test(source)) return true;
  return isList && previous.node.type === node.type && marker(previous.node) === marker(node);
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
        gap !== null && (!edited || /\n[^\S\n]*\r?\n/.test(gap) || canTouch(previous.node, node));
      // The end of the previous block is not part of a gap that was cut off by the file end.
      out += usable && gap ? gap : eol + eol;
    }

    const verbatim =
      source !== undefined &&
      !(source.openEnded && i < entries.length - 1) &&
      !(previous && !adjacent && clashes(source.text, node, previous));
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
