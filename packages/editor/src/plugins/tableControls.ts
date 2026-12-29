import { Plugin } from 'prosemirror-state';
import type { Command } from 'prosemirror-state';
import type { EditorView } from 'prosemirror-view';
import {
  CellSelection,
  TableMap,
  addColumnAfter,
  addColumnBefore,
  addRowAfter,
  addRowBefore,
  deleteTable,
  findTable,
  moveTableColumn,
  moveTableRow,
} from 'prosemirror-tables';
import { alignColumn, removeColumn, removeRow } from './tables.js';

type Axis = 'row' | 'column';

const BUTTONS: { label: string; title: string; command: Command }[] = [
  { label: '+ Row ↑', title: 'Insert row above', command: addRowBefore },
  { label: '+ Row ↓', title: 'Insert row below', command: addRowAfter },
  { label: '− Row', title: 'Delete row', command: removeRow },
  { label: '+ Col ←', title: 'Insert column left', command: addColumnBefore },
  { label: '+ Col →', title: 'Insert column right', command: addColumnAfter },
  { label: '− Col', title: 'Delete column', command: removeColumn },
  { label: '⇤', title: 'Align column left', command: alignColumn('left') },
  { label: '↔', title: 'Align column center', command: alignColumn('center') },
  { label: '⇥', title: 'Align column right', command: alignColumn('right') },
  { label: '✕', title: 'Delete table', command: deleteTable },
];

const GRIP_SIZE = 14;
/** Pointer travel in px that turns a click on a grip into a drag. */
const DRAG_THRESHOLD = 4;

/**
 * Toolbar and drag handles around the table that contains the selection.
 * Clicking a handle selects its row or column, dragging it moves it.
 */
export function buildTableControlsPlugin(): Plugin {
  return new Plugin({ view: (view) => new TableControls(view) });
}

interface Drag {
  axis: Axis;
  from: number;
  to: number;
  start: number;
  moved: boolean;
}

class TableControls {
  private readonly root = document.createElement('div');
  private readonly toolbar = document.createElement('div');
  private readonly grips = document.createElement('div');
  private readonly indicator = document.createElement('div');
  private readonly container: HTMLElement | null;
  private drag: Drag | null = null;
  /** Grips are only rebuilt when the table shape changes, so a drag keeps its element. */
  private shape = '';
  private readonly onResize = () => this.update();

  constructor(private readonly view: EditorView) {
    this.root.className = 'table-controls';
    this.root.hidden = true;
    this.toolbar.className = 'table-toolbar';
    this.toolbar.setAttribute('role', 'toolbar');
    this.toolbar.setAttribute('aria-label', 'Table');
    this.indicator.className = 'table-drop-indicator';
    this.indicator.hidden = true;
    for (const { label, title, command } of BUTTONS) {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = label;
      button.title = title;
      button.setAttribute('aria-label', title);
      // Keep focus and selection in the editor.
      button.addEventListener('mousedown', (e) => e.preventDefault());
      button.addEventListener('click', () => {
        command(this.view.state, this.view.dispatch);
        this.view.focus();
      });
      this.toolbar.append(button);
    }
    this.root.append(this.toolbar, this.grips, this.indicator);
    this.container = view.dom.parentElement;
    this.container?.append(this.root);
    window.addEventListener('resize', this.onResize);
    this.update();
  }

  destroy(): void {
    window.removeEventListener('resize', this.onResize);
    this.root.remove();
  }

  private current() {
    const found = this.view.editable ? findTable(this.view.state.selection.$from) : null;
    return found && { ...found, map: TableMap.get(found.node) };
  }

  update(): void {
    const table = this.current();
    this.root.hidden = !table;
    if (!table || !this.container) {
      this.drag = null;
      this.shape = '';
      return;
    }
    const shape = `${table.map.height}x${table.map.width}`;
    if (shape !== this.shape) {
      this.shape = shape;
      this.grips.replaceChildren(
        ...Array.from({ length: table.map.width }, (_, i) => this.createGrip('column', i)),
        ...Array.from({ length: table.map.height }, (_, i) => this.createGrip('row', i)),
      );
    }
    this.layout();
  }

  /** Extent of a row or column in viewport coordinates. */
  private rects(axis: Axis): DOMRect[] {
    const table = this.current();
    if (!table) return [];
    const { map, start } = table;
    const count = axis === 'row' ? map.height : map.width;
    return Array.from({ length: count }, (_, i) => {
      const pos = map.map[axis === 'row' ? i * map.width : i]!;
      const dom = this.view.nodeDOM(start + pos) as HTMLElement;
      return dom.getBoundingClientRect();
    });
  }

  private place(el: HTMLElement, left: number, top: number, width?: number, height?: number): void {
    const base = this.container!.getBoundingClientRect();
    el.style.left = `${left - base.left + this.container!.scrollLeft}px`;
    el.style.top = `${Math.max(0, top - base.top + this.container!.scrollTop)}px`;
    if (width !== undefined) el.style.width = `${width}px`;
    if (height !== undefined) el.style.height = `${height}px`;
  }

  private layout(): void {
    const columns = this.rects('column');
    const rows = this.rects('row');
    if (!columns[0] || !rows[0]) return;
    const { left, top } = columns[0];
    const grips = [...this.grips.children] as HTMLElement[];
    columns.forEach((r, i) => this.place(grips[i]!, r.left, top - GRIP_SIZE, r.width, GRIP_SIZE));
    rows.forEach((r, i) =>
      this.place(grips[columns.length + i]!, left - GRIP_SIZE, r.top, GRIP_SIZE, r.height),
    );
    this.place(this.toolbar, left, top - GRIP_SIZE - 6 - this.toolbar.offsetHeight);
  }

  private createGrip(axis: Axis, index: number): HTMLElement {
    const grip = document.createElement('button');
    grip.type = 'button';
    grip.className = `table-grip table-grip--${axis}`;
    grip.title = `Drag to move the ${axis}, click to select it`;
    grip.setAttribute('aria-label', `Move ${axis} ${index + 1}`);
    grip.tabIndex = -1;
    const coordinate = (e: PointerEvent) => (axis === 'row' ? e.clientY : e.clientX);

    grip.addEventListener('mousedown', (e) => e.preventDefault());
    grip.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      grip.setPointerCapture?.(e.pointerId);
      this.drag = { axis, from: index, to: index, start: coordinate(e), moved: false };
    });
    grip.addEventListener('pointermove', (e) => {
      const { drag } = this;
      if (!drag) return;
      const at = coordinate(e);
      if (!drag.moved && Math.abs(at - drag.start) < DRAG_THRESHOLD) return;
      drag.moved = true;
      grip.classList.add('is-dragging');
      drag.to = this.indexAt(axis, at);
      this.showIndicator(drag);
    });
    grip.addEventListener('pointerup', () => {
      const { drag } = this;
      this.endDrag(grip);
      if (!drag) return;
      if (drag.moved) this.move(drag);
      else this.select(axis, index);
      this.view.focus();
    });
    grip.addEventListener('pointercancel', () => this.endDrag(grip));
    return grip;
  }

  private endDrag(grip: HTMLElement): void {
    this.drag = null;
    this.indicator.hidden = true;
    grip.classList.remove('is-dragging');
  }

  private indexAt(axis: Axis, at: number): number {
    const rects = this.rects(axis);
    const hit = rects.findIndex((r) => at < (axis === 'row' ? r.bottom : r.right));
    return hit < 0 ? rects.length - 1 : hit;
  }

  private showIndicator({ axis, from, to }: Drag): void {
    this.indicator.hidden = from === to;
    const target = this.rects(axis)[to];
    const rows = this.rects('row');
    const columns = this.rects('column');
    if (!target || !rows[0] || !columns[0]) return;
    const { left, top } = columns[0];
    const right = columns[columns.length - 1]!.right;
    const bottom = rows[rows.length - 1]!.bottom;
    if (axis === 'row') {
      const y = to > from ? target.bottom : target.top;
      this.place(this.indicator, left, y - 1, right - left, 3);
    } else {
      const x = to > from ? target.right : target.left;
      this.place(this.indicator, x - 1, top, 3, bottom - top);
    }
  }

  private move({ axis, from, to }: Drag): void {
    const table = this.current();
    if (!table || from === to) return;
    const command = axis === 'row' ? moveTableRow : moveTableColumn;
    command({ from, to, pos: table.start })(this.view.state, this.view.dispatch);
  }

  private select(axis: Axis, index: number): void {
    const table = this.current();
    if (!table) return;
    const { map, start } = table;
    const pos = start + map.map[axis === 'row' ? index * map.width : index]!;
    const $cell = this.view.state.doc.resolve(pos);
    const selection = axis === 'row' ? CellSelection.rowSelection($cell) : CellSelection.colSelection($cell);
    this.view.dispatch(this.view.state.tr.setSelection(selection));
  }
}
