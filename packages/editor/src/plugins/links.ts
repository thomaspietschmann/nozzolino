import { Plugin, TextSelection } from 'prosemirror-state';
import type { Command } from 'prosemirror-state';
import type { EditorView } from 'prosemirror-view';
import { schema } from '../schema.js';

/** Opens the destination of a Markdown link as written in the note. */
export type OpenLinkFn = (href: string) => void;
/** Returns the link destination for a dropped file, or null if it has no path. */
export type LinkForFileFn = (file: File) => Promise<string | null>;

const URL_PATTERN = /^(?:https?:\/\/|mailto:)\S+$/i;

export function buildLinkPlugin(options: { openLink?: OpenLinkFn; linkForFile?: LinkForFileFn }): Plugin {
  const { openLink, linkForFile } = options;
  // The link under the mouse when the button went down. The cursor then moves there, which
  // redraws the link with its Markdown syntax, so the later events may not reach it.
  let pressed: string | null = null;
  return new Plugin({
    props: {
      handleDOMEvents: {
        mousedown(view, event) {
          pressed = anchorAt(view, event)?.getAttribute('href') ?? null;
          return false;
        },
        // A plain tap on touch screens.
        click(view, event) {
          const anchor = anchorAt(view, event);
          if (!anchor) return false;
          event.preventDefault();
          if (!openLink || (event as PointerEvent).pointerType !== 'touch') return false;
          openLink(anchor.getAttribute('href')!);
          return true;
        },
      },

      // Ctrl/Cmd+click with the mouse.
      handleClick(_view, _pos, event) {
        if (!openLink || pressed === null || !(event.ctrlKey || event.metaKey)) return false;
        openLink(pressed);
        return true;
      },

      // A URL pasted over selected text links that text.
      handlePaste(view, event) {
        const url = event.clipboardData?.getData('text/plain').trim() ?? '';
        const { from, to, empty, $from, $to } = view.state.selection;
        if (empty || !URL_PATTERN.test(url) || !$from.sameParent($to)) return false;
        if (!$from.parent.inlineContent || $from.parent.type.spec.code) return false;
        view.dispatch(view.state.tr.addMark(from, to, schema.marks.link.create({ href: url })));
        return true;
      },

      // Dropped files are linked, not copied. Images are handled by the image plugin.
      handleDrop(view, event) {
        const files = [...(event.dataTransfer?.files ?? [])].filter((f) => !f.type.startsWith('image/'));
        if (!linkForFile || view.dragging || files.length === 0) return false;
        event.preventDefault();
        const pos = view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos;
        void insertFileLinks(view, files, linkForFile, pos ?? view.state.selection.from);
        return true;
      },
    },
  });
}

function anchorAt(view: EditorView, event: MouseEvent): Element | null {
  const anchor = (event.target as Element).closest?.('a[href]');
  return anchor && view.dom.contains(anchor) ? anchor : null;
}

/** Links the selected text to `href`, or inserts `text` as a link. False inside code. */
export function insertLink(text: string, href: string): Command {
  return (state, dispatch) => {
    const { selection, tr } = state;
    const { from, to, empty, $from, $to } = selection;
    const mark = schema.marks.link.create({ href });
    const isText = selection instanceof TextSelection;
    if (isText && !$from.parent.type.allowsMarkType(mark.type)) return false;
    if (isText && !empty && $from.sameParent($to)) tr.addMark(from, to, mark);
    else tr.insert(to, schema.text(text, [mark]));
    dispatch?.(tr.scrollIntoView());
    return true;
  };
}

async function insertFileLinks(
  view: EditorView,
  files: File[],
  linkForFile: LinkForFileFn,
  pos: number,
): Promise<void> {
  const links: { name: string; href: string }[] = [];
  for (const file of files) {
    const href = await linkForFile(file);
    if (href) links.push({ name: file.name, href });
  }
  if (view.isDestroyed || links.length === 0) return;
  const { tr } = view.state;
  let at = Math.min(pos, tr.doc.content.size);
  const start = at;
  links.forEach(({ name, href }, i) => {
    if (i > 0) tr.insertText(' ', at++);
    const before = tr.doc.content.size;
    tr.insert(at, schema.text(name, [schema.marks.link.create({ href })]));
    at += tr.doc.content.size - before;
  });
  if (at > start) view.dispatch(tr);
}
