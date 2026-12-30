import { Plugin, PluginKey, TextSelection } from 'prosemirror-state';
import { Decoration, DecorationSet } from 'prosemirror-view';
import type { EditorView } from 'prosemirror-view';

const key = new PluginKey<DecorationSet>('matchHighlight');

/** Marks a search hit until the user edits the note or moves the cursor. */
export function buildMatchHighlightPlugin(): Plugin<DecorationSet> {
  return new Plugin<DecorationSet>({
    key,
    state: {
      init: () => DecorationSet.empty,
      apply(tr, current) {
        const match = tr.getMeta(key) as { from: number; to: number } | undefined;
        if (match) {
          return DecorationSet.create(tr.doc, [
            Decoration.inline(match.from, match.to, { class: 'search-match' }),
          ]);
        }
        return tr.docChanged || tr.selectionSet ? DecorationSet.empty : current;
      },
    },
    props: { decorations: (state) => key.getState(state) },
  });
}

/**
 * Scrolls to the first occurrence of `text` and marks it. It is not selected: the next key
 * press would replace it, and on touch screens a selection means that text is being copied.
 */
export function showMatch(view: EditorView, text: string): void {
  const wanted = text.toLowerCase();
  let from = -1;
  view.state.doc.descendants((node, pos) => {
    if (from >= 0) return false;
    const index = node.isText ? node.text!.toLowerCase().indexOf(wanted) : -1;
    if (index >= 0) from = pos + index;
    return from < 0;
  });
  if (from < 0) return;
  const { tr } = view.state;
  view.dispatch(
    tr
      .setSelection(TextSelection.create(tr.doc, from))
      .setMeta(key, { from, to: from + text.length })
      .scrollIntoView(),
  );
}
