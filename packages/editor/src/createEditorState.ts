import { EditorState } from 'prosemirror-state';
import { history } from 'prosemirror-history';
import { dropCursor } from 'prosemirror-dropcursor';
import { gapCursor } from 'prosemirror-gapcursor';
import { tableEditing } from 'prosemirror-tables';
import { schema } from './schema.js';
import { fromMarkdown } from './serialization/fromMarkdown.js';
import { buildInputRules } from './plugins/inputRules.js';
import { buildKeymaps } from './plugins/keymaps.js';
import { buildCursorRevealPlugin } from './plugins/cursorReveal.js';
import { buildMatchHighlightPlugin } from './plugins/matchHighlight.js';
import { buildSyntaxHighlightPlugin } from './plugins/syntaxHighlight.js';
import type { ResolveImageSrcFn, SaveImageFn } from './plugins/images.js';
import { buildImagePastePlugin, buildImageViewPlugin } from './plugins/images.js';
import type { LinkForFileFn, OpenLinkFn } from './plugins/links.js';
import { buildLinkPlugin } from './plugins/links.js';
import { buildTableControlsPlugin } from './plugins/tableControls.js';
import { buildTableShapePlugin } from './plugins/tables.js';
import { buildTaskPlugin } from './plugins/tasks.js';
import type { CreateNoteFn } from './plugins/wikilink.js';
import { buildWikilinkValidationPlugin } from './plugins/wikilink.js';
import type { GetSuggestions, GetTypeSuggestions } from './plugins/wikilinkAutocomplete.js';
import { buildWikilinkPlugin } from './plugins/wikilinkAutocomplete.js';

export interface CreateEditorStateOptions {
  content?: string;
  saveImage?: SaveImageFn;
  resolveImageSrc?: ResolveImageSrcFn;
  openLink?: OpenLinkFn;
  linkForFile?: LinkForFileFn;
  getSuggestions?: GetSuggestions;
  getTypeSuggestions?: GetTypeSuggestions;
  isResolved?: (title: string) => boolean;
  onCreateNote?: CreateNoteFn;
  onNavigate?: (title: string) => void;
}

export function createEditorState(options: CreateEditorStateOptions = {}): EditorState {
  const {
    content = '',
    saveImage,
    resolveImageSrc,
    openLink,
    linkForFile,
    getSuggestions,
    getTypeSuggestions,
    isResolved,
    onCreateNote,
    onNavigate,
  } = options;

  const doc = fromMarkdown(content);

  const plugins = [
    buildInputRules(),
    ...buildKeymaps(),
    history(),
    buildCursorRevealPlugin(),
    buildMatchHighlightPlugin(),
    buildSyntaxHighlightPlugin(),
    tableEditing(),
    buildTableShapePlugin(),
    buildTableControlsPlugin(),
    buildTaskPlugin(),
    buildLinkPlugin({ openLink, linkForFile }),
    dropCursor(),
    gapCursor(),
  ];

  if (getSuggestions) {
    // In front of the keymaps, which would consume Enter and Tab otherwise.
    plugins.unshift(buildWikilinkPlugin(getSuggestions, getTypeSuggestions, onCreateNote));
  }

  if (isResolved) {
    plugins.push(buildWikilinkValidationPlugin(isResolved, onCreateNote, onNavigate));
  }

  if (saveImage) {
    plugins.push(buildImagePastePlugin(saveImage));
  }

  if (resolveImageSrc) {
    plugins.push(buildImageViewPlugin(resolveImageSrc));
  }

  return EditorState.create({ doc, schema, plugins });
}

/** State for a view that only shows a note: rendered like in the editor, without any controls. */
export function createReadOnlyState(
  options: Pick<CreateEditorStateOptions, 'content' | 'resolveImageSrc' | 'isResolved'> = {},
): EditorState {
  const { content = '', resolveImageSrc, isResolved } = options;
  const plugins = [buildSyntaxHighlightPlugin()];
  if (resolveImageSrc) plugins.push(buildImageViewPlugin(resolveImageSrc));
  const validation = isResolved ? [buildWikilinkValidationPlugin(isResolved)] : [];
  return EditorState.create({ doc: fromMarkdown(content), schema, plugins: [...plugins, ...validation] });
}
