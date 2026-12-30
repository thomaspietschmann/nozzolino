export { schema } from './schema.js';
export { createEditorState, createReadOnlyState } from './createEditorState.js';
export type { CreateEditorStateOptions } from './createEditorState.js';
export { fromMarkdown } from './serialization/fromMarkdown.js';
export { toMarkdown } from './serialization/toMarkdown.js';
export { insertImages } from './plugins/images.js';
export type { ResolveImageSrcFn, SaveImageFn } from './plugins/images.js';
export { insertLink } from './plugins/links.js';
export type { LinkForFileFn, OpenLinkFn } from './plugins/links.js';
export { showMatch } from './plugins/matchHighlight.js';
export { insertTable } from './plugins/tables.js';
export { showMarkdown } from './externalContent.js';
export { refreshWikilinks } from './plugins/wikilink.js';
export type { CreateNoteFn } from './plugins/wikilink.js';
export { insertWikilink, isLinkable, retitleWikilinks } from './plugins/wikilinkText.js';
export type { GetSuggestions, WikilinkSuggestion } from './plugins/wikilinkAutocomplete.js';

// Re-export ProseMirror primitives so ui package doesn't need a direct dep
export { EditorView } from 'prosemirror-view';
export { TextSelection } from 'prosemirror-state';
