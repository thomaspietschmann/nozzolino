import { keymap } from 'prosemirror-keymap';
import {
  chainCommands,
  toggleMark,
  setBlockType,
  wrapIn,
  exitCode,
  joinUp,
  joinDown,
  lift,
  selectParentNode,
  baseKeymap,
} from 'prosemirror-commands';
import { undo, redo } from 'prosemirror-history';
import {
  liftListItem,
  sinkListItem,
} from 'prosemirror-schema-list';
import type { Command, Plugin } from 'prosemirror-state';
import { isInTable } from 'prosemirror-tables';
import { schema } from '../schema.js';
import {
  breakInCell,
  moveColumn,
  moveRow,
  nextCell,
  nextRow,
  previousCell,
  tableFromTypedRow,
} from './tables.js';
import { splitItem } from './tasks.js';

const mac = typeof navigator !== 'undefined' && /Mac/.test(navigator.platform);

export function buildKeymaps(): Plugin[] {
  const keys: Record<string, Command> = {
    'Mod-z': undo,
    'Shift-Mod-z': redo,
    'Mod-b': toggleMark(schema.marks['strong']!),
    'Mod-i': toggleMark(schema.marks['em']!),
    'Mod-`': toggleMark(schema.marks['code']!),
    'Shift-Mod-s': toggleMark(schema.marks['strikethrough']!),
    // In a table these would merge cells.
    'Alt-ArrowUp': chainCommands(isInTable, joinUp),
    'Alt-ArrowDown': chainCommands(isInTable, joinDown),
    'Mod-BracketLeft': lift,
    Escape: selectParentNode,
    'Shift-Enter': chainCommands(exitCode, breakInCell),
    'Mod-Shift-Alt-ArrowUp': moveRow(-1),
    'Mod-Shift-Alt-ArrowDown': moveRow(1),
    'Mod-Shift-Alt-ArrowLeft': moveColumn(-1),
    'Mod-Shift-Alt-ArrowRight': moveColumn(1),
    'Mod-1': setBlockType(schema.nodes['heading']!, { level: 1 }),
    'Mod-2': setBlockType(schema.nodes['heading']!, { level: 2 }),
    'Mod-3': setBlockType(schema.nodes['heading']!, { level: 3 }),
    'Mod-0': setBlockType(schema.nodes['paragraph']!),
    'Mod->': wrapIn(schema.nodes['blockquote']!),
    Enter: chainCommands(nextRow, tableFromTypedRow, splitItem),
    // Tab: next table cell, or indent list item when inside a list; otherwise swallow the key so the
    // browser does not cycle focus away from the editor.  In code blocks, insert
    // two spaces as indentation instead.
    Tab: (state, dispatch) => {
      if (nextCell(state, dispatch)) return true;
      if (sinkListItem(schema.nodes['list_item']!)(state, dispatch)) return true;
      if (state.selection.$from.parent.type.name === 'code_block') {
        if (dispatch) dispatch(state.tr.insertText('  '));
        return true;
      }
      return true; // swallow Tab everywhere to prevent focus cycling
    },
    // Shift-Tab: outdent list item; otherwise swallow to prevent reverse focus cycling.
    'Shift-Tab': (state, dispatch) => {
      if (previousCell(state, dispatch)) return true;
      liftListItem(schema.nodes['list_item']!)(state, dispatch);
      return true;
    },
  };

  if (!mac) {
    keys['Ctrl-y'] = redo;
  } else {
    // Cmd+` (Mod-`) is intercepted by Electron's default "Cycle Windows" menu accelerator
    // on macOS and never reaches ProseMirror.  Register Ctrl+` as a working alternative.
    keys['Ctrl-`'] = toggleMark(schema.marks['code']!);
  }

  return [keymap(keys), keymap(baseKeymap)];
}
