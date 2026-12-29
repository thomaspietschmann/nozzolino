import type { Node as PmNode } from 'prosemirror-model';
import { Plugin, PluginKey } from 'prosemirror-state';
import { Decoration, DecorationSet } from 'prosemirror-view';
import type { EditorView } from 'prosemirror-view';
import type { EditorState } from 'prosemirror-state';
import { placePopup } from './popup.js';

// ─── Schema extension ────────────────────────────────────────────────────────

export function wikilinkNodeSpec() {
  return {
    wikilink: {
      inline: true,
      group: 'inline',
      selectable: true,
      atom: true,
      attrs: {
        title: {},
        relationshipType: { default: null },
      },
      parseDOM: [
        {
          tag: 'span[data-wikilink]',
          getAttrs(dom: HTMLElement) {
            return {
              title: dom.getAttribute('data-title') ?? '',
              relationshipType: dom.getAttribute('data-rel') || null,
            };
          },
        },
      ],
      toDOM(node: PmNode): [string, Record<string, string>, string] {
        const { title, relationshipType } = node.attrs as {
          title: string;
          relationshipType: string | null;
        };
        return [
          'span',
          {
            'data-wikilink': '',
            'data-title': title,
            'data-rel': relationshipType ?? '',
            class: 'wikilink',
          },
          `[[${title}${relationshipType ? `||${relationshipType}` : ''}]]`,
        ];
      },
    },
  };
}

// ─── Unresolved link decoration plugin ───────────────────────────────────────

const REFRESH_META = 'wikilinkRefresh';

/** Re-evaluates which wikilinks are resolved. Call when the list of notes changes. */
export function refreshWikilinks(view: EditorView): void {
  view.dispatch(view.state.tr.setMeta(REFRESH_META, true));
}

export type CreateNoteFn = (title: string, options?: { background: boolean }) => void;

/**
 * Marks links to missing notes. While the cursor is right behind such a link, i.e. when it
 * was just typed, a small warning offers to create the note.
 */
export function buildWikilinkValidationPlugin(
  isResolved: (title: string) => boolean,
  onCreateNote?: CreateNoteFn,
  onNavigate?: (title: string) => void
): Plugin<DecorationSet> {
  const key = new PluginKey<DecorationSet>('wikilinkValidation');

  const missingAtCursor = (state: EditorState) => {
    const { empty, $from } = state.selection;
    const node = empty ? $from.nodeBefore : null;
    if (node?.type.name !== 'wikilink') return null;
    const { title } = node.attrs as { title: string };
    return isResolved(title) ? null : { title, pos: $from.pos - node.nodeSize };
  };

  return new Plugin<DecorationSet>({
    key,
    state: {
      init(_cfg, state) {
        return buildValidationDecorations(state.doc, isResolved);
      },
      apply(tr, old) {
        if (!tr.docChanged && !tr.getMeta(REFRESH_META)) return old;
        return buildValidationDecorations(tr.doc, isResolved);
      },
    },
    props: {
      decorations(state) {
        return key.getState(state) ?? DecorationSet.empty;
      },
      // Click on a wikilink: resolved → navigate to the target note;
      // unresolved → create it.
      handleClickOn(_view, _pos, node, _nodePos, _event, _direct) {
        if (node.type.name !== 'wikilink') return false;
        const { title } = node.attrs as { title: string };
        const action = isResolved(title) ? onNavigate : onCreateNote;
        if (!action) return false;
        action(title);
        return true;
      },
      handleKeyDown(view, event) {
        if (event.key !== 'Enter' || !(event.ctrlKey || event.metaKey)) return false;
        const missing = missingAtCursor(view.state);
        if (!missing || !onCreateNote) return false;
        onCreateNote(missing.title, { background: true });
        return true;
      },
    },
    view(editorView) {
      let popup: HTMLElement | null = null;
      const hide = () => {
        popup?.remove();
        popup = null;
      };
      const update = () => {
        hide();
        const missing = onCreateNote && editorView.editable ? missingAtCursor(editorView.state) : null;
        const link = missing && editorView.nodeDOM(missing.pos);
        if (!missing || !(link instanceof HTMLElement)) return;
        popup = document.createElement('div');
        popup.className = 'wikilink-missing';
        popup.setAttribute('role', 'status');
        const text = document.createElement('span');
        text.textContent = `No note called “${missing.title}”`;
        const button = document.createElement('button');
        button.textContent = 'Create note';
        button.title = 'Ctrl/⌘ + Enter';
        // Keep the cursor in the editor.
        popup.addEventListener('mousedown', (event) => event.preventDefault());
        button.addEventListener('click', () => {
          hide();
          onCreateNote?.(missing.title, { background: true });
        });
        popup.append(text, button);
        document.body.append(popup);
        placePopup(popup, link.getBoundingClientRect());
      };
      const reposition = () => popup && update();
      editorView.dom.addEventListener('blur', hide);
      window.addEventListener('scroll', reposition, true);
      return {
        update,
        destroy() {
          editorView.dom.removeEventListener('blur', hide);
          window.removeEventListener('scroll', reposition, true);
          hide();
        },
      };
    },
  });
}

function buildValidationDecorations(
  doc: PmNode,
  isResolved: (title: string) => boolean
): DecorationSet {
  const decos: Decoration[] = [];

  doc.descendants((node, pos) => {
    if (node.type.name === 'wikilink') {
      const title = (node.attrs as { title: string }).title;
      if (!isResolved(title)) {
        decos.push(Decoration.node(pos, pos + node.nodeSize, { class: 'wikilink--unresolved' }));
      }
    }
  });

  return DecorationSet.create(doc, decos);
}
