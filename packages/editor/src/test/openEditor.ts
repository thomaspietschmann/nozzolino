import { EditorView } from 'prosemirror-view';
import { TextSelection } from 'prosemirror-state';
import { createEditorState } from '../createEditorState.js';
import type { CreateEditorStateOptions } from '../createEditorState.js';
import { toMarkdown } from '../serialization/toMarkdown.js';

// jsdom has no layout, and no rectangles for ranges at all; scrolling to the cursor asks for them.
Range.prototype.getClientRects = () => [new DOMRect(0, 0, 1, 1)] as unknown as DOMRectList;

/** Test helper: a mounted editor that is driven like a user would. */
export function openEditor(content: string, options: CreateEditorStateOptions = {}) {
  const mount = document.createElement('div');
  document.body.append(mount);
  const view = new EditorView(mount, { state: createEditorState({ ...options, content }) });

  return {
    view,
    markdown: () => toMarkdown(view.state.doc),
    /** Places the cursor behind the first occurrence of `text`. */
    cursorAfter(text: string) {
      let at = -1;
      view.state.doc.descendants((node, pos) => {
        const index = node.isText ? node.text!.indexOf(text) : -1;
        if (at < 0 && index >= 0) at = pos + index + text.length;
      });
      if (at < 0) throw new Error(`not found: ${text}`);
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, at)));
    },
    select(from: number, to: number) {
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, from, to)));
    },
    /** Types character by character, so that input rules run. */
    type(text: string) {
      for (const ch of text) {
        const { from, to } = view.state.selection;
        const insert = () => view.state.tr.insertText(ch, from, to);
        if (!view.someProp('handleTextInput', (f) => f(view, from, to, ch, insert))) view.dispatch(insert());
      }
    },
    press(key: string, modifiers: KeyboardEventInit = {}) {
      const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...modifiers });
      view.dom.dispatchEvent(event);
      return event.defaultPrevented;
    },
    close() {
      view.destroy();
      mount.remove();
    },
  };
}

export type TestEditor = ReturnType<typeof openEditor>;
