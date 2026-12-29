import { Plugin, TextSelection } from 'prosemirror-state';
import type { Command, EditorState, Transaction } from 'prosemirror-state';
import type { Node } from 'prosemirror-model';
import {
  TableMap,
  addRow,
  deleteColumn,
  deleteRow,
  deleteTable,
  goToNextCell,
  isInTable,
  moveTableColumn,
  moveTableRow,
  selectedRect,
} from 'prosemirror-tables';
import { schema } from '../schema.js';

const { table, table_row, table_header, table_cell, paragraph } = schema.nodes;

export type TableAlign = 'left' | 'center' | 'right' | null;

/** Builds a table; `header` supplies the text of the header cells. */
function createTable(rows: number, header: string[]): Node {
  const cell = (text: string, row: number) =>
    (row === 0 ? table_header : table_cell).create(
      null,
      paragraph.create(null, text ? schema.text(text) : null),
    );
  return table.create(
    null,
    Array.from({ length: rows }, (_, row) =>
      table_row.create(null, header.map((text) => cell(row === 0 ? text : '', row))),
    ),
  );
}

/** Puts `node` in place of the current block (if empty or `replace`) or behind it. */
function placeTable(state: EditorState, node: Node, replace: boolean): { tr: Transaction; pos: number } | null {
  const { $from } = state.selection;
  if ($from.depth === 0) return null;
  const depth = $from.depth;
  const index = $from.index(depth - 1);
  const container = $from.node(depth - 1);
  const replaces = replace || ($from.parent.type === paragraph && $from.parent.content.size === 0);
  if (!container.canReplaceWith(replaces ? index : index + 1, index + 1, table)) return null;

  const pos = replaces ? $from.before() : $from.after();
  const tr = state.tr.replaceWith(pos, $from.after(), node);
  // Always leave a place to continue writing below the table.
  if (index + 1 === container.childCount) tr.insert(pos + node.nodeSize, paragraph.create());
  return { tr, pos };
}

/** Inserts an empty table (one header row included) and moves the cursor into it. */
export function insertTable(rows = 3, columns = 3): Command {
  return (state, dispatch) => {
    if (isInTable(state)) return false;
    const placed = placeTable(state, createTable(rows, Array<string>(columns).fill('')), false);
    if (!placed) return false;
    if (dispatch) {
      const { tr, pos } = placed;
      dispatch(tr.setSelection(TextSelection.near(tr.doc.resolve(pos + 1))).scrollIntoView());
    }
    return true;
  };
}

/** Enter behind a typed `| a | b |` turns the line into a table with that header. */
export const tableFromTypedRow: Command = (state, dispatch) => {
  const { $from, empty } = state.selection;
  const { parent } = $from;
  if (!empty || parent.type !== paragraph || $from.parentOffset !== parent.content.size) return false;
  if (isInTable(state) || parent.childCount !== 1 || !parent.firstChild!.isText) return false;
  const row = /^\|(.+)\|\s*$/.exec(parent.textContent)?.[1];
  const header = row?.split(/(?<!\\)\|/).map((text) => text.trim().replace(/\\\|/g, '|')) ?? [];
  if (header.length < 2 || header.every((text) => !text)) return false;

  const node = createTable(2, header);
  const placed = placeTable(state, node, true);
  if (!placed) return false;
  if (dispatch) {
    const { tr, pos } = placed;
    const firstBodyCell = pos + 1 + node.firstChild!.nodeSize + 1;
    dispatch(tr.setSelection(TextSelection.near(tr.doc.resolve(firstBodyCell))).scrollIntoView());
  }
  return true;
};

function selectCell(tr: Transaction, tableStart: number, row: number, column: number): Transaction {
  const map = TableMap.get(tr.doc.nodeAt(tableStart - 1)!);
  const pos = tableStart + map.map[row * map.width + column]!;
  return tr.setSelection(TextSelection.near(tr.doc.resolve(pos + 1))).scrollIntoView();
}

/** Tab: next cell; behind the last cell a new row is added. */
export const nextCell: Command = (state, dispatch) => {
  if (!isInTable(state)) return false;
  if (goToNextCell(1)(state, dispatch)) return true;
  const rect = selectedRect(state);
  dispatch?.(selectCell(addRow(state.tr, rect, rect.map.height), rect.tableStart, rect.map.height, 0));
  return true;
};

export const previousCell: Command = (state, dispatch) =>
  isInTable(state) && (goToNextCell(-1)(state, dispatch) || true);

/** Enter: same column in the next row; behind the last row a new one is added. */
export const nextRow: Command = (state, dispatch) => {
  if (!isInTable(state)) return false;
  const rect = selectedRect(state);
  const tr = state.tr;
  if (rect.bottom === rect.map.height) addRow(tr, rect, rect.bottom);
  dispatch?.(selectCell(tr, rect.tableStart, rect.bottom, rect.left));
  return true;
};

/** Shift-Enter: line break inside the cell. */
export const breakInCell: Command = (state, dispatch) => {
  if (!isInTable(state)) return false;
  dispatch?.(state.tr.replaceSelectionWith(schema.nodes.hard_break.create()).scrollIntoView());
  return true;
};

/** Removing the last row or column removes the table. */
export const removeRow: Command = (state, dispatch) =>
  isInTable(state) && (deleteRow(state, dispatch) || deleteTable(state, dispatch));
export const removeColumn: Command = (state, dispatch) =>
  isInTable(state) && (deleteColumn(state, dispatch) || deleteTable(state, dispatch));

export function moveRow(direction: 1 | -1): Command {
  return (state, dispatch) => {
    if (!isInTable(state)) return false;
    const { top, map } = selectedRect(state);
    const to = top + direction;
    if (to < 0 || to >= map.height) return false;
    return moveTableRow({ from: top, to })(state, dispatch);
  };
}

export function moveColumn(direction: 1 | -1): Command {
  return (state, dispatch) => {
    if (!isInTable(state)) return false;
    const { left, map } = selectedRect(state);
    const to = left + direction;
    if (to < 0 || to >= map.width) return false;
    return moveTableColumn({ from: left, to })(state, dispatch);
  };
}

/** Sets the alignment of the selected columns. */
export function alignColumn(align: TableAlign): Command {
  return (state, dispatch) => {
    if (!isInTable(state)) return false;
    const { map, tableStart, left, right, table: node } = selectedRect(state);
    const { tr } = state;
    for (const pos of map.cellsInRect({ left, right, top: 0, bottom: map.height })) {
      tr.setNodeMarkup(tableStart + pos, null, { ...node.nodeAt(pos)!.attrs, align });
    }
    dispatch?.(tr);
    return true;
  };
}

/**
 * GFM knows exactly one header row and one alignment per column. Restores both
 * after rows were added, moved or pasted.
 */
export function buildTableShapePlugin(): Plugin {
  return new Plugin({
    appendTransaction(transactions, _oldState, state) {
      if (!transactions.some((tr) => tr.docChanged)) return null;
      const { tr } = state;
      state.doc.descendants((node, pos) => {
        if (node.type !== table) return !node.isTextblock;
        const map = TableMap.get(node);
        for (let row = 0; row < map.height; row++) {
          for (let column = 0; column < map.width; column++) {
            const cellPos = map.map[row * map.width + column]!;
            const rect = map.findCell(cellPos);
            if (rect.top !== row || rect.left !== column) continue;
            const cell = node.nodeAt(cellPos)!;
            const type = row === 0 ? table_header : table_cell;
            const align = node.nodeAt(map.map[column]!)!.attrs['align'] as TableAlign;
            if (cell.type !== type || cell.attrs['align'] !== align) {
              tr.setNodeMarkup(pos + 1 + cellPos, type, { ...cell.attrs, align });
            }
          }
        }
        return false;
      });
      return tr.docChanged ? tr : null;
    },
  });
}
