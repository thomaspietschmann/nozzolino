import { Plugin } from 'prosemirror-state';
import type { Command } from 'prosemirror-state';
import { splitListItem } from 'prosemirror-schema-list';
import { schema } from '../schema.js';

const { list_item } = schema.nodes;

/** Clicking the checkbox of a task item toggles it. */
export function buildTaskPlugin(): Plugin {
  return new Plugin({
    props: {
      handleDOMEvents: {
        click(view, event) {
          const box = event.target;
          if (!(box instanceof HTMLInputElement) || box.type !== 'checkbox') return false;
          const li = box.closest('li');
          if (!li || !view.editable) return false;
          // The document decides about the state; it redraws the checkbox.
          event.preventDefault();
          const pos = view.posAtDOM(li.querySelector('.task-item__content')!, 0);
          const $pos = view.state.doc.resolve(pos);
          for (let depth = $pos.depth; depth > 0; depth--) {
            const node = $pos.node(depth);
            if (node.type !== list_item) continue;
            const checked = !(node.attrs['checked'] as boolean);
            view.dispatch(view.state.tr.setNodeMarkup($pos.before(depth), null, { checked }));
            return true;
          }
          return false;
        },
      },
    },
  });
}

/** Enter in a list; the item behind a task starts unchecked. */
export const splitItem: Command = (state, dispatch) => {
  const { $from } = state.selection;
  const item = $from.depth >= 2 ? $from.node(-1) : null;
  const isTask = item?.type === list_item && item.attrs['checked'] !== null;
  return splitListItem(list_item, isTask ? { checked: false } : undefined)(state, dispatch);
};
