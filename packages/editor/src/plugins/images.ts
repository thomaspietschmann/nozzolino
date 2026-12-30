import { Plugin, PluginKey } from 'prosemirror-state';
import type { Node } from 'prosemirror-model';
import type { EditorView, NodeView } from 'prosemirror-view';
import { schema } from '../schema.js';

/** Persists an image and returns the link destination to write into the note. */
export type SaveImageFn = (blob: Blob, ext: string) => Promise<string>;

/**
 * Turns the destination written in the note into a URL the browser can load.
 * Object URLs are revoked by the editor. Null: the image does not exist.
 */
export type ResolveImageSrcFn = (src: string) => Promise<string | null>;

const key = new PluginKey('images');

/** Stores image files like pasted ones and inserts them at the cursor. Rejects if that fails. */
export async function insertImages(view: EditorView, files: File[]): Promise<void> {
  await (key.get(view.state)?.spec['insertFiles'] as InsertFiles | undefined)?.(view, files, null);
}

/** `pos` null: in place of the selection. */
type InsertFiles = (view: EditorView, files: File[], pos: number | null) => Promise<void>;

/**
 * Stores pasted and dropped image files through `saveImage` and inserts an
 * image node that refers to them.
 */
export function buildImagePastePlugin(saveImage: SaveImageFn): Plugin {
  const insertFiles: InsertFiles = async (view, files, pos) => {
    for (const file of files) {
      const ext = file.type.slice('image/'.length).split('+')[0] || 'png';
      const src = await saveImage(file, ext);
      if (view.isDestroyed) return;
      const node = schema.nodes['image']!.create({ src });
      const { tr } = view.state;
      view.dispatch(
        pos === null
          ? tr.replaceSelectionWith(node)
          : tr.insert(Math.min(pos, tr.doc.content.size), node),
      );
    }
  };
  const insert: (...args: Parameters<InsertFiles>) => void = (...args) =>
    void insertFiles(...args).catch(console.error);
  const imagesIn = (data: DataTransfer | null) =>
    [...(data?.items ?? [])]
      .filter((item) => item.kind !== 'string' && item.type.startsWith('image/'))
      .map((item) => item.getAsFile())
      .filter((file): file is File => file !== null);

  return new Plugin({
    key,
    insertFiles,
    props: {
      handlePaste(view: EditorView, event: ClipboardEvent): boolean {
        // Spreadsheets offer a picture of the copied cells next to the table itself.
        if (/<table[\s>]/i.test(event.clipboardData?.getData('text/html') ?? '')) return false;
        const images = imagesIn(event.clipboardData);
        if (images.length === 0) return false;
        event.preventDefault();
        insert(view, images, null);
        return true;
      },
      handleDrop(view: EditorView, event: DragEvent): boolean {
        // Moving content inside the editor is not a file drop.
        if (view.dragging) return false;
        const images = imagesIn(event.dataTransfer);
        if (images.length === 0) return false;
        event.preventDefault();
        const pos = view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos;
        insert(view, images, pos ?? null);
        return true;
      },
    },
  });
}

/** Renders images through `resolveSrc`; the document keeps the original destination. */
export function buildImageViewPlugin(resolveSrc: ResolveImageSrcFn): Plugin {
  return new Plugin({
    props: { nodeViews: { image: (node) => new ImageView(node, resolveSrc) } },
  });
}

class ImageView implements NodeView {
  readonly dom = document.createElement('img');
  private src: string | null = null;
  private destroyed = false;

  constructor(
    private node: Node,
    private readonly resolveSrc: ResolveImageSrcFn,
  ) {
    this.dom.addEventListener('error', () => this.dom.classList.add('image--missing'));
    this.update(node);
  }

  update(node: Node): boolean {
    if (node.type !== this.node.type) return false;
    this.node = node;
    const { src, alt, title } = node.attrs as { src: string; alt: string | null; title: string | null };
    this.dom.alt = alt ?? '';
    this.dom.title = title ?? '';
    if (src !== this.src) {
      this.src = src;
      void this.load(src);
    }
    return true;
  }

  private async load(src: string): Promise<void> {
    const url = /^(https?|data|blob):/i.test(src) ? src : await this.resolveSrc(src).catch(() => null);
    if (this.destroyed || src !== this.src) {
      revoke(url);
      return;
    }
    revoke(this.dom.src);
    this.dom.classList.toggle('image--missing', url === null);
    if (url === null) {
      // Browsers show the alternative text only for images that failed to load.
      this.dom.alt ||= src;
      this.dom.src = 'data:,';
    } else {
      this.dom.src = url;
    }
  }

  ignoreMutation(): boolean {
    return true;
  }

  destroy(): void {
    this.destroyed = true;
    revoke(this.dom.src);
  }
}

function revoke(url: string | null): void {
  if (url?.startsWith('blob:')) URL.revokeObjectURL(url);
}
