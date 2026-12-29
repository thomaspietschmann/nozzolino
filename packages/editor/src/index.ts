export { schema } from './schema.js';
export { createEditorState } from './createEditorState.js';
export type { CreateEditorStateOptions } from './createEditorState.js';
export { fromMarkdown } from './serialization/fromMarkdown.js';
export { toMarkdown } from './serialization/toMarkdown.js';
export type { ResolveImageSrcFn, SaveImageFn } from './plugins/images.js';
export type { LinkForFileFn, OpenLinkFn } from './plugins/links.js';
export { insertTable } from './plugins/tables.js';
export { refreshWikilinks } from './plugins/wikilink.js';
export type { GetSuggestions, WikilinkSuggestion } from './plugins/wikilink.js';

// Re-export ProseMirror primitives so ui package doesn't need a direct dep
export { EditorView } from 'prosemirror-view';
export { TextSelection } from 'prosemirror-state';
