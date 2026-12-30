/** Relations between the URIs of Android's Storage Access Framework. */

const TREE = /^content:\/\/([^/]+)\/tree\/([^/?#]+)/;
const DOCUMENT = /^content:\/\/([^/]+)\/(?:tree\/[^/]+\/)?document\/([^/?#]+)$/;

function parse(uri: string, pattern: RegExp): { authority: string; id: string } | null {
  const match = pattern.exec(uri);
  if (!match) return null;
  try {
    return { authority: match[1]!, id: decodeURIComponent(match[2]!) };
  } catch {
    return null;
  }
}

/**
 * Path of a document below a folder, or null. Works for the storage of the device, whose ids
 * are paths ("primary:Notes/a.md"). Ids of other providers do not tell where a file is.
 */
export function pathInFolder(folderUri: string, documentUri: string): string | null {
  const folder = parse(folderUri, TREE);
  const document = parse(documentUri, DOCUMENT);
  if (!folder || folder.authority !== document?.authority) return null;
  const prefix = folder.id.endsWith(':') ? folder.id : `${folder.id}/`;
  if (!document.id.startsWith(prefix) || !prefix.includes(':')) return null;
  return document.id.slice(prefix.length) || null;
}

/**
 * Where a file could be below a folder, going by the text of its URI. File managers hand out
 * URIs of their own, which often contain the path. The caller has to compare the contents.
 */
export function likelyPathInFolder(folderUri: string, fileUri: string): string | null {
  const folder = parse(folderUri, TREE)?.id.split(':')[1];
  if (!folder) return null;
  let path: string;
  try {
    path = decodeURIComponent(fileUri);
  } catch {
    return null;
  }
  const at = path.indexOf(`/${folder}/`);
  return at < 0 ? null : path.slice(at + folder.length + 2) || null;
}
