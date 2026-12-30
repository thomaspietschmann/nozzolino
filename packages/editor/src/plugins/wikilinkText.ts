import type { Mark, Node as PmNode, Slice } from 'prosemirror-model';
import type { Command, EditorState, Transaction } from 'prosemirror-state';
import { TextSelection } from 'prosemirror-state';
import { WIKILINK_REGEX, wikiLinkReader } from '@notes-app/common';
import { EXTERNAL_CONTENT } from '../meta.js';

/** One character per leaf node, so that text offsets equal document offsets. */
export const LEAF = '\ufffc';

/** Longer texts behind `[[` are prose, not a link somebody is typing. */
const MAX_LINK_TEXT = 200;

export interface WikilinkAttrs {
  title: string;
  relationshipType: string | null;
}

/** An unfinished `[[Title`, `[[Title|` or `[[Title||type` in front of the cursor. */
export interface LinkText {
  /** Position of the opening brackets. */
  from: number;
  /** End of the text that belongs to the link; behind the cursor if that was moved back. */
  end: number;
  mode: 'title' | 'type';
  title: string;
  type: string;
}

/** Whether `[[title||type]]` reads as a link with exactly these parts. */
export function isLinkable(title: string, type: string | null = null): boolean {
  const source = `[[${title}${type ? `||${type}` : ''}]]`;
  const match = WIKILINK_REGEX.exec(source);
  return (
    match?.[0] === source &&
    match[1] === title.trim() &&
    title === title.trim() &&
    (match[2] ?? null) === (type?.trim() || null) &&
    !/^[[^]|\[\[|[\r\n]/.test(source.slice(2))
  );
}

/** Code and raw HTML show their text literally. */
function isLiteral(marks: readonly Mark[]): boolean {
  return marks.some((mark) => mark.type.name === 'code' || mark.type.name === 'raw_html');
}

function acceptsLink(parent: PmNode, index: number): boolean {
  const type = parent.type.schema.nodes['wikilink']!;
  return parent.inlineContent && parent.canReplaceWith(index, index, type);
}

export function linkTextAtCursor(state: EditorState): LinkText | null {
  const { selection } = state;
  if (!(selection instanceof TextSelection) || !selection.empty) return null;
  const { $from } = selection;
  if (!acceptsLink($from.parent, $from.index()) || isLiteral($from.marks())) return null;
  const text = $from.parent.textBetween(0, $from.parentOffset, '\n', LEAF);
  const start = text.lastIndexOf('[[');
  if (start < 0 || text.length - start > MAX_LINK_TEXT) return null;
  const match = /^(?![\s[^])([^\]|\n\ufffc]*)(?:\||\|\|([^\]\n\ufffc]*))?$/.exec(text.slice(start + 2));
  if (!match) return null;
  return {
    from: $from.start() + start,
    end: $from.pos,
    mode: match[2] === undefined ? 'title' : 'type',
    title: match[1]!.trim(),
    type: match[2]?.trim() ?? '',
  };
}

/** Replaces from..to with a link and puts the cursor behind it. */
export function replaceWithLink(tr: Transaction, from: number, to: number, attrs: WikilinkAttrs): Transaction {
  const marks = (tr.doc.nodeAt(from)?.marks ?? []).filter((mark) => mark.type.name !== 'link');
  const node = tr.doc.type.schema.nodes['wikilink']!.create(attrs, null, marks);
  tr.replaceWith(from, to, node);
  return tr;
}

/**
 * Inserts a link at the cursor. Selected text is kept in front of it, unless it is the
 * title of the link. False where links are not possible, e.g. in code.
 */
export function insertWikilink(title: string, relationshipType: string | null): Command {
  return (state, dispatch) => {
    const { from, to, $to } = state.selection;
    if (!isLinkable(title, relationshipType)) return false;
    if (!acceptsLink($to.parent, $to.index()) || isLiteral($to.marks())) return false;
    const selected = state.doc.textBetween(from, to, '\n', LEAF);
    const start = selected.toLowerCase() === title.toLowerCase() ? from : to;
    if (dispatch) {
      const tr = replaceWithLink(state.tr, start, to, { title, relationshipType });
      dispatch(tr.setSelection(TextSelection.create(tr.doc, start + 1)).scrollIntoView());
    }
    return true;
  };
}

/** Points all links to `from` at `to`, e.g. when a note had to be created under another name. */
export function retitleWikilinks(from: string, to: string): Command {
  return (state, dispatch) => {
    const { tr } = state;
    state.doc.descendants((node, pos) => {
      if (node.type.name === 'wikilink' && node.attrs['title'] === from) {
        tr.setNodeMarkup(pos, null, { ...node.attrs, title: to }, node.marks);
      }
    });
    if (tr.docChanged) dispatch?.(tr);
    return tr.docChanged;
  };
}

interface InsertedRange {
  from: number;
  to: number;
  /** Plain text was inserted, as opposed to nodes that were moved or restored. */
  isText: boolean;
}

function insertedRanges(transactions: readonly Transaction[]): InsertedRange[] {
  const ranges: InsertedRange[] = [];
  transactions.forEach((tr, t) => {
    tr.steps.forEach((step, s) => {
      const content = (step as { slice?: Slice }).slice?.content;
      const isText = tr.getMeta('paste') === true || (content?.childCount === 1 && content.firstChild!.isText);
      step.getMap().forEach((_oldFrom, _oldTo, from, to) => {
        const map = (pos: number, bias: number) =>
          transactions
            .slice(t + 1)
            .reduce((at, later) => later.mapping.map(at, bias), tr.mapping.slice(s + 1).map(pos, bias));
        ranges.push({ from: map(from, -1), to: map(to, 1), isText });
      });
    });
  });
  return ranges;
}

/**
 * Turns links that were just completed into nodes, however the text got there: typed,
 * composed by a soft keyboard or pasted. Bracketed text that was there before stays text,
 * because the file has it escaped.
 */
export function convertCompletedLinks(
  transactions: readonly Transaction[],
  state: EditorState,
  canonicalTitle: (title: string) => string,
): Transaction | null {
  if (!transactions.some((tr) => tr.docChanged)) return null;
  // Undo must be able to get back to the text.
  if (transactions.some((tr) => tr.getMeta('history$') || tr.getMeta(EXTERNAL_CONTENT))) return null;

  const links = new Map<number, { to: number; attrs: WikilinkAttrs }>();
  for (const range of insertedRanges(transactions)) {
    state.doc.nodesBetween(Math.max(0, range.from - 1), Math.min(state.doc.content.size, range.to + 1), (block, pos) => {
      if (!block.isTextblock) return true;
      const text = block.textBetween(0, block.content.size, '\n', LEAF);
      const read = wikiLinkReader(text);
      for (let at = text.indexOf('[['); at >= 0; at = text.indexOf('[[', at + 1)) {
        const link = read(at);
        if (!link || link.type === '') continue;
        const source = text.slice(at, link.end);
        if (source.includes(LEAF) || source.includes('\n')) continue;
        const attrs = { title: link.title.trim(), relationshipType: link.type?.trim() || null };
        if (!isLinkable(attrs.title, attrs.relationshipType)) continue;
        const from = pos + 1 + at;
        const to = from + source.length;
        const isTouched = from < range.to && to > range.from;
        const isMoved = from >= range.from && to <= range.to && !range.isText;
        if (!isTouched || isMoved) continue;
        let isCode = false;
        state.doc.nodesBetween(from, to, (node) => void (isCode ||= isLiteral(node.marks)));
        if (isCode || !acceptsLink(block, state.doc.resolve(from).index())) continue;
        links.set(from, { to, attrs: { ...attrs, title: canonicalTitle(attrs.title) } });
        at += source.length - 1;
      }
      return false;
    });
  }
  if (links.size === 0) return null;
  const { tr } = state;
  for (const [from, { to, attrs }] of [...links].sort(([a], [b]) => b - a)) {
    replaceWithLink(tr, from, to, attrs);
  }
  return tr;
}
