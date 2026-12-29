import { Selection } from 'prosemirror-state';
import type { EditorView } from 'prosemirror-view';
import type { Node } from 'prosemirror-model';
import { EXTERNAL_CONTENT } from './meta.js';
import { fromMarkdown } from './serialization/fromMarkdown.js';
import { getBlockSource, setBlockSource, setDocSource } from './serialization/sourceMap.js';

interface Change {
  from: number;
  to: number;
  nodes: Node[];
}

/** Smallest set of whole nodes to replace, so that everything else keeps its undo steps. */
function collectChanges(before: Node, after: Node, start: number, changes: Change[]): void {
  const shared = Math.min(before.childCount, after.childCount);
  let head = 0;
  let from = start;
  while (head < shared && before.child(head).eq(after.child(head))) from += before.child(head++).nodeSize;
  let tail = 0;
  while (
    tail < shared - head &&
    before.child(before.childCount - 1 - tail).eq(after.child(after.childCount - 1 - tail))
  ) {
    tail++;
  }
  const removed = before.children.slice(head, before.childCount - tail);
  const added = after.children.slice(head, after.childCount - tail);
  if (removed.length !== added.length) {
    const to = removed.reduce((pos, node) => pos + node.nodeSize, from);
    changes.push({ from, to, nodes: added });
    return;
  }
  removed.forEach((node, i) => {
    const other = added[i]!;
    if (!node.eq(other)) {
      if (!node.isLeaf && node.sameMarkup(other)) collectChanges(node, other, from + 1, changes);
      else changes.push({ from, to: from + node.nodeSize, nodes: [other] });
    }
    from += node.nodeSize;
  });
}

/**
 * Shows another version of the note's file, e.g. after a rename or an external change.
 * Keeps the undo history of unchanged text and the cursor. Bypasses `dispatchTransaction`,
 * because the content comes from the file and is no edit.
 */
export function showMarkdown(view: EditorView, markdown: string): void {
  const { state } = view;
  const doc = fromMarkdown(markdown);
  const changes: Change[] = [];
  collectChanges(state.doc, doc, 0, changes);

  let { tr } = state;
  for (const { from, to, nodes } of changes.reverse()) tr.replaceWith(from, to, nodes);
  // Fitting may have changed the content; the file has the last word.
  if (!tr.doc.eq(doc)) tr = state.tr.replaceWith(0, state.doc.content.size, doc.content);
  const { anchor } = state.selection;
  if (tr.mapping.mapResult(anchor).deletedAcross) {
    tr.setSelection(Selection.near(tr.doc.resolve(Math.min(anchor, tr.doc.content.size))));
  }
  tr.setMeta('addToHistory', false).setMeta(EXTERNAL_CONTENT, true);
  const next = state.apply(tr);

  // Unchanged blocks are still the old objects, but their place in the file is new.
  if (next.doc.eq(doc)) {
    doc.forEach((node, _offset, i) => {
      const source = getBlockSource(node);
      if (source) setBlockSource(next.doc.child(i), source);
    });
    setDocSource(next.doc, markdown);
  }
  view.updateState(next);
}
