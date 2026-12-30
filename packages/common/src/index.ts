export type {
  Frontmatter,
  Outlink,
  NoteRecord,
  SyncStatus,
  SyncReport,
  HeldDeletes,
  ConflictRecord,
  ConflictResolution,
  VaultConfig,
  SyncSettings,
  FolderOverview,
  SearchResult,
  SearchSnippet,
  OpenFileRequest,
} from './types.js';

export {
  FRONTMATTER_FIELDS,
  SYNTAX_HIGHLIGHT_LANGUAGES,
  ACCENT_PRESETS,
  DEFAULT_ACCENT,
  IPC,
  SYNCTHING_CONFLICT_INFIX,
  AUTOSAVE_DEBOUNCE_MS,
  TAG_SOFT_CAP,
  SEARCH_DEBOUNCE_MS,
  SEARCH_SNIPPET_LENGTH,
} from './constants.js';

export type { SyntaxHighlightLanguage, AccentPresetKey, IpcChannel } from './constants.js';

export { parseFrontmatter, serializeFrontmatter } from './frontmatter.js';

export {
  WIKILINK_REGEX,
  parseWikiLinks,
  replaceWikiLinkTarget,
  findWikiLinks,
  wikiLinkReader,
  finder,
  findInlineLinks,
  replaceMatches,
} from './wikilinks.js';
export type { WikiLinkMatch, InlineLinkMatch } from './wikilinks.js';

export { posixJoin, posixDirname, posixBasename } from './posixPath.js';

export {
  encodeLinkPath,
  decodeLinkPath,
  resolveLinkTarget,
  rewriteLinkDestinations,
  attachmentDir,
  relativeTo,
  relinkMovedFolder,
  isAndroidFileLink,
  relinkMovedNote,
  relinkAfterRename,
} from './linkPath.js';
export type { LinkTarget, NoteRename, RelinkOptions } from './linkPath.js';

export { sha1Hex } from './sha1.js';

export { sha256Hex16, sha256Hex16Bytes } from './sha256.js';

export { bytesToBase64, base64ToBytes } from './base64.js';
