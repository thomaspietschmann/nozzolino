import type { EditorState, Transaction } from 'prosemirror-state';
import { Plugin, PluginKey, TextSelection } from 'prosemirror-state';
import { Decoration, DecorationSet } from 'prosemirror-view';
import type { EditorView } from 'prosemirror-view';
import { EXTERNAL_CONTENT } from '../meta.js';
import { placePopup } from './popup.js';
import type { CreateNoteFn } from './wikilink.js';
import type { LinkText, WikilinkAttrs } from './wikilinkText.js';
import { LEAF, convertCompletedLinks, isLinkable, linkTextAtCursor, replaceWithLink } from './wikilinkText.js';

export interface WikilinkSuggestion {
  title: string;
  emoji: string | null;
}

export type GetSuggestions = (query: string) => WikilinkSuggestion[];
export type GetTypeSuggestions = (query: string) => string[];

interface AutocompleteState {
  /** The unfinished link the list is shown for; null while it is closed. */
  link: LinkText | null;
  selectedIndex: number;
  /** Start of a link whose list was closed with Escape. */
  dismissed: number | null;
}

interface Item extends WikilinkAttrs {
  label: string;
  isNew?: boolean;
  createsNote?: boolean;
}

const CLOSED: AutocompleteState = { link: null, selectedIndex: 0, dismissed: null };
const key = new PluginKey<AutocompleteState>('wikilinkAutocomplete');

/**
 * Suggests note titles behind `[[` and relationship types behind `||`, and turns completed
 * links into nodes. The state follows from the text in front of the cursor, so it does not
 * matter whether that was typed, composed, pasted or deleted.
 */
export function buildWikilinkPlugin(
  getSuggestions: GetSuggestions,
  getTypeSuggestions: GetTypeSuggestions = () => [],
  onCreateNote?: CreateNoteFn,
): Plugin<AutocompleteState> {
  /** Spelling of an existing title: renames only find links that are written like the file. */
  const canonicalTitle = (title: string): string => {
    const titles = getSuggestions(title).map((s) => s.title);
    if (titles.includes(title)) return title;
    return titles.find((t) => t.toLowerCase() === title.toLowerCase()) ?? title;
  };

  const itemsFor = ({ mode, title, type }: LinkText): Item[] => {
    if (mode === 'type') {
      const target = canonicalTitle(title);
      const items: Item[] = getTypeSuggestions(type)
        .filter((t) => isLinkable(target, t))
        .map((t) => ({ label: t, title: target, relationshipType: t }));
      if (type && !items.some((item) => item.relationshipType === type)) {
        items.push({ label: `New type "${type}"`, title: target, relationshipType: type, isNew: true });
      }
      return items;
    }
    const items: Item[] = getSuggestions(title)
      .filter((s) => isLinkable(s.title))
      .map((s) => ({
        label: (s.emoji ? `${s.emoji} ` : '') + s.title,
        title: s.title,
        relationshipType: null,
      }));
    const exists = items.some((item) => item.title.toLowerCase() === title.toLowerCase());
    if (exists || !isLinkable(title)) return items;
    const missing = { title, relationshipType: null, isNew: true };
    // Enter must not create files by accident, so the plain link comes first.
    if (items.length === 0) items.push({ ...missing, label: `Link to "${title}" (no such note)` });
    if (onCreateNote) items.push({ ...missing, label: `Create "${title}"`, createsNote: true });
    return items;
  };

  const choose = (view: EditorView, link: LinkText, item: Item): void => {
    const tr = replaceWithLink(view.state.tr, link.from, link.end, {
      title: item.title,
      relationshipType: item.relationshipType,
    });
    tr.setSelection(TextSelection.create(tr.doc, link.from + 1));
    view.dispatch(tr.scrollIntoView());
    if (item.createsNote) onCreateNote?.(item.title, { background: true });
  };

  /** Leaving the type field keeps the link, with the type as far as it was typed. */
  const finishType = (tr: Transaction, link: LinkText): Transaction | null => {
    const typed = tr.doc.textBetween(link.from, link.end, '\n', LEAF).split('||')[1]?.trim() || null;
    const attrs = { title: canonicalTitle(link.title), relationshipType: typed };
    return isLinkable(attrs.title, typed) ? replaceWithLink(tr, link.from, link.end, attrs) : null;
  };

  const close = (view: EditorView, link: LinkText): void => {
    const { state } = view;
    const finished = link.mode === 'type' ? finishType(state.tr, link) : null;
    view.dispatch(finished ?? state.tr.setMeta(key, { ...CLOSED, dismissed: link.from }));
  };

  /** `||` right behind an untyped link opens it again to add the type. */
  const reopenLink = (view: EditorView, from: number, to: number, text: string): boolean => {
    const { state } = view;
    const $from = state.doc.resolve(from);
    const before = $from.parent.textBetween(0, $from.parentOffset, '\n', LEAF) + text;
    if (!before.endsWith(`${LEAF}||`)) return false;
    const pos = $from.start() + before.length - 3;
    const node = state.doc.nodeAt(pos);
    if (node?.type.name !== 'wikilink' || node.attrs['relationshipType'] !== null) return false;
    const source = `[[${node.attrs['title'] as string}||`;
    const tr = state.tr.replaceWith(pos, to, state.schema.text(source, node.marks));
    tr.setSelection(TextSelection.create(tr.doc, pos + source.length));
    view.dispatch(tr.scrollIntoView());
    return true;
  };

  return new Plugin<AutocompleteState>({
    key,

    state: {
      init: () => CLOSED,
      apply(tr, previous, _oldState, state): AutocompleteState {
        const meta = tr.getMeta(key) as AutocompleteState | undefined;
        if (meta) return meta;
        if (!tr.docChanged && !tr.selectionSet) return previous;
        const link = linkTextAtCursor(state);
        if (!link || tr.getMeta(EXTERNAL_CONTENT)) return CLOSED;
        const dismissed = previous.dismissed === null ? null : tr.mapping.map(previous.dismissed);
        if (dismissed === link.from) return { ...CLOSED, dismissed };
        // Only typing opens the list, moving the cursor does not.
        if (!previous.link && !tr.docChanged) return CLOSED;

        const old = previous.link;
        const isSame = old !== null && tr.mapping.map(old.from, -1) === link.from;
        if (isSame) link.end = Math.max(link.end, tr.mapping.map(old.end));
        const isUnchanged = isSame && old.mode === link.mode && old.title === link.title && old.type === link.type;
        return { link, selectedIndex: isUnchanged ? previous.selectedIndex : 0, dismissed: null };
      },
    },

    appendTransaction(transactions, oldState, state) {
      const converted = convertCompletedLinks(transactions, state, canonicalTitle);
      if (converted) return converted;
      const left = key.getState(oldState)?.link;
      const isMove = transactions.some((tr) => tr.selectionSet) && !transactions.some((tr) => tr.docChanged);
      return isMove && left?.mode === 'type' && !key.getState(state)?.link ? finishType(state.tr, left) : null;
    },

    props: {
      handleTextInput(view, from, to, text, deflt): boolean {
        if (reopenLink(view, from, to, text)) return true;
        const link = key.getState(view.state)?.link;
        if (!link || text.includes(']')) return false;
        // Bypasses the input rules: `my_note_a` inside brackets is a title, not emphasis.
        view.dispatch(deflt());
        return true;
      },

      handleKeyDown(view, event): boolean {
        const state = key.getState(view.state);
        const link = state?.link;
        if (!link || event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) return false;
        if (event.key === 'Escape') {
          close(view, link);
          return true;
        }
        const items = itemsFor(link);
        const isAccept = event.key === 'Enter' || event.key === 'Tab';
        if (items.length === 0) {
          if (!isAccept || link.mode !== 'type') return false;
          close(view, link);
          return true;
        }
        const index = Math.min(state.selectedIndex, items.length - 1);
        if (isAccept) {
          choose(view, link, items[index]!);
          return true;
        }
        if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return false;
        const step = event.key === 'ArrowDown' ? 1 : -1;
        const selectedIndex = (index + step + items.length) % items.length;
        view.dispatch(view.state.tr.setMeta(key, { ...state, selectedIndex }));
        return true;
      },

      handleDOMEvents: {
        blur(view) {
          const link = key.getState(view.state)?.link;
          // Not when the whole window lost the focus: the user comes back to finish the link.
          if (link && document.hasFocus() && view.dom.isConnected) close(view, link);
          return false;
        },
      },

      decorations(state: EditorState): DecorationSet {
        const link = key.getState(state)?.link;
        if (!link) return DecorationSet.empty;
        return DecorationSet.create(state.doc, [
          Decoration.inline(link.from, link.end, { class: 'wikilink-trigger' }),
        ]);
      },
    },

    view(editorView) {
      let dropdown: HTMLDivElement | null = null;

      const render = () => {
        const state = key.getState(editorView.state);
        const link = state?.link;
        const items = link ? itemsFor(link) : [];
        if (!link || (items.length === 0 && link.mode === 'title')) {
          dropdown?.remove();
          dropdown = null;
          return;
        }
        if (!dropdown) {
          dropdown = document.createElement('div');
          dropdown.className = 'wikilink-dropdown';
          dropdown.addEventListener('mousedown', (event) => event.preventDefault());
          document.body.append(dropdown);
        }
        const selected = Math.min(state.selectedIndex, items.length - 1);
        const rows = items.map((item, i) => {
          const el = document.createElement('button');
          el.className = 'wikilink-dropdown__item';
          el.classList.toggle('is-selected', i === selected);
          el.classList.toggle('wikilink-dropdown__item--create', item.isNew === true);
          el.textContent = item.label;
          el.addEventListener('mousedown', (event) => {
            event.preventDefault();
            choose(editorView, link, item);
          });
          return el;
        });
        if (rows.length === 0) {
          const hint = document.createElement('div');
          hint.className = 'wikilink-dropdown__hint';
          hint.textContent = 'Relationship type, e.g. client of';
          dropdown.replaceChildren(hint);
        } else {
          dropdown.replaceChildren(...rows);
        }
        placePopup(dropdown, editorView.coordsAtPos(editorView.state.selection.from));
        rows[selected]?.scrollIntoView?.({ block: 'nearest' });
      };

      const onScroll = (event: Event) => {
        if (dropdown && !dropdown.contains(event.target as Node)) render();
      };
      window.addEventListener('scroll', onScroll, true);
      return {
        update: render,
        destroy() {
          window.removeEventListener('scroll', onScroll, true);
          dropdown?.remove();
        },
      };
    },
  });
}
