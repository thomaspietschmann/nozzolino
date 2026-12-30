import { Plugin, PluginKey } from 'prosemirror-state';
import { Decoration, DecorationSet } from 'prosemirror-view';
import type { EditorState } from 'prosemirror-state';
import type { Mark, ResolvedPos } from 'prosemirror-model';

const key = new PluginKey<DecorationSet>('cursorReveal');

/** Longer link destinations are cut in the middle, or they would push the text away. */
const MAX_HREF = 40;

/**
 * Typora-style cursor reveal: the Markdown syntax of whatever the cursor is in becomes
 * visible: bold, italic, code, strikethrough, links, headings, quotes and list markers.
 *
 * The characters are attributes that styles.css shows with ::before and ::after. They never
 * enter the document or the saved Markdown, and the cursor cannot get into them. Those of
 * headings, quotes and lists are next to the text, which therefore does not move.
 */
export function buildCursorRevealPlugin(): Plugin<DecorationSet> {
  return new Plugin<DecorationSet>({
    key,
    state: {
      init: (_config, state) => buildDecorations(state),
      apply(tr, old, _prevState, newState): DecorationSet {
        if (!tr.docChanged && !tr.selectionSet) return old;
        return buildDecorations(newState);
      },
    },
    props: {
      decorations: (state) => key.getState(state),
    },
  });
}

/** Opening and closing characters of a mark; null if there is nothing to show. */
function syntaxOf(mark: Mark): [open: string, close: string] | null {
  const markup = mark.attrs['markup'] as string | undefined;
  switch (mark.type.name) {
    case 'strong':
    case 'em':
      return [markup!, markup!];
    case 'code':
      return ['`', '`'];
    case 'strikethrough':
      return ['~~', '~~'];
    case 'link': {
      const href = mark.attrs['href'] as string;
      const half = MAX_HREF / 2;
      const short = href.length > MAX_HREF ? `${href.slice(0, half)}…${href.slice(-half)}` : href;
      return ['[', `](${short})`];
    }
    default:
      return null;
  }
}

function buildDecorations(state: EditorState): DecorationSet {
  const { $from } = state.selection;
  return DecorationSet.create(state.doc, [...inlineSyntax($from), ...blockSyntax($from)]);
}

/** The marks at the cursor, each over its whole extent. */
function inlineSyntax($from: ResolvedPos): Decoration[] {
  const { parent } = $from;
  const active = $from.marks().filter((mark) => syntaxOf(mark) !== null);
  if (active.length === 0) return [];

  // Text nodes of the paragraph; `at` is the one with the cursor.
  const nodes: { from: number; to: number; marks: readonly Mark[] }[] = [];
  parent.forEach((node, offset) => {
    const from = $from.start() + offset;
    nodes.push({ from, to: from + node.nodeSize, marks: node.marks });
  });
  const has = (index: number, mark: Mark) =>
    nodes[index]?.marks.some((m) => m.eq(mark)) ?? false;
  const cursor = nodes.findIndex(({ from, to }) => from <= $from.pos && $from.pos <= to);
  const at = has(cursor, active[0]!) ? cursor : cursor + 1;

  // One pair of pseudo-elements per text node, so marks that begin together share it.
  const open = new Map<number, string>();
  const close = new Map<number, string>();
  for (const mark of active) {
    if (!has(at, mark)) continue;
    let first = at;
    let last = at;
    while (has(first - 1, mark)) first--;
    while (has(last + 1, mark)) last++;
    const [before, after] = syntaxOf(mark)!;
    open.set(first, (open.get(first) ?? '') + before);
    close.set(last, after + (close.get(last) ?? ''));
  }
  return [...new Set([...open.keys(), ...close.keys()])].map((index) => {
    const attrs: Record<string, string> = { class: 'reveal' };
    if (open.has(index)) attrs['data-reveal-open'] = open.get(index)!;
    if (close.has(index)) attrs['data-reveal-close'] = close.get(index)!;
    return Decoration.inline(nodes[index]!.from, nodes[index]!.to, attrs);
  });
}

/** The heading, the innermost quote and the innermost list item around the cursor. */
function blockSyntax($from: ResolvedPos): Decoration[] {
  const decorations: Decoration[] = [];
  const reveal = (depth: number, attrs: Record<string, string>) =>
    decorations.push(Decoration.node($from.before(depth), $from.after(depth), attrs));
  const innermost = (name: string) => {
    for (let depth = $from.depth; depth > 0; depth--) {
      if ($from.node(depth).type.name === name) return depth;
    }
    return 0;
  };

  const heading = innermost('heading');
  if (heading > 0) {
    reveal(heading, { 'data-reveal-heading': '#'.repeat($from.node(heading).attrs['level'] as number) });
  }
  const quote = innermost('blockquote');
  // The line in the quote that has the cursor.
  if (quote > 0 && quote < $from.depth) reveal(quote + 1, { 'data-reveal-quote': '>' });
  const item = innermost('list_item');
  // Numbers look like their Markdown already, and a checkbox has to stay one.
  if (item > 0 && $from.node(item).attrs['checked'] === null) {
    const { type, attrs } = $from.node(item - 1);
    if (type.name === 'bullet_list') {
      reveal(item, { style: `list-style-type: "${attrs['bullet'] as string}  "` });
    }
  }
  return decorations;
}
