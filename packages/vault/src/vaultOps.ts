import {
  parseFrontmatter,
  serializeFrontmatter,
  replaceWikiLinkTarget,
  posixJoin,
  posixBasename,
  posixDirname,
  encodeLinkPath,
  resolveLinkTarget,
  rewriteLinkDestinations,
} from '@notes-app/common';
import type { Frontmatter, NoteRecord, ConflictRecord } from '@notes-app/common';
import { isConflictFile, primaryPathForConflict, freeConflictPath } from '@notes-app/sync';
import type { VaultFS } from './VaultFS.js';
import type { VaultIndex } from './VaultIndex.js';
import { atomicWrite } from './atomicWrite.js';
import { mergeForSave } from './saveNote.js';
import { createPathLock } from './pathLock.js';
import { foldFileName, pickFreeTitle, sanitizeTitle } from './fileNames.js';

/** Serialises read-modify-write cycles per note path. */
const noteLock = createPathLock();
/** Serialises operations that check for a free file name and then claim it. */
const nameLock = createPathLock();
const ALL_NAMES = '';

/** Thrown when an operation would overwrite an existing file with another note. */
export class NoteExistsError extends Error {
  constructor(title: string) {
    super(`A note named "${title}" already exists.`);
    this.name = 'NoteExistsError';
  }
}

export interface VaultOpsContext {
  vaultFS: VaultFS;
  index: VaultIndex;
  generateId: () => string;
  /** Called after every successful write so callers can track self-written paths. */
  onDidWrite?: (relativePath: string, content: string) => void;
}

/**
 * Writes content atomically and notifies ctx.onDidWrite so callers can
 * attribute the resulting watcher event as a self-write echo.
 */
async function writeAttributed(
  ctx: VaultOpsContext,
  relativePath: string,
  content: string,
): Promise<void> {
  await atomicWrite(ctx.vaultFS, relativePath, content);
  ctx.onDidWrite?.(relativePath, content);
}

export async function writeNote(
  ctx: VaultOpsContext,
  relativePath: string,
  body: string,
): Promise<void> {
  const { vaultFS, index, generateId } = ctx;
  await noteLock(vaultFS, relativePath, async () => {
    let rawExisting: string | null = null;
    try {
      rawExisting = await vaultFS.readFile(relativePath);
    } catch (err) {
      // New file — mergeForSave handles null gracefully. An existing file that
      // cannot be read must not lose its frontmatter, so fail instead.
      if (await vaultFS.exists(relativePath)) throw err;
    }
    const inMemoryId = index.getNoteByPath(relativePath)?.id ?? generateId();
    const merged = mergeForSave(rawExisting, body, { id: inMemoryId });
    await writeAttributed(ctx, relativePath, merged);
    await index.addOrRefresh(vaultFS, relativePath);
  });
}

/** Creates a note. An existing title gets a numeric suffix ("Untitled 2"), never overwritten. */
export async function createNote(ctx: VaultOpsContext, title: string): Promise<NoteRecord> {
  const { vaultFS, index, generateId } = ctx;
  return nameLock(vaultFS, ALL_NAMES, async () => {
    // Compare against the directory, not the index: unparsable files are not indexed.
    const entries = await vaultFS.listDirectory('');
    const freeTitle = pickFreeTitle(title, new Set(entries.map((e) => foldFileName(e.name))));
    const fileName = `${sanitizeTitle(freeTitle)}.md`;
    const now = new Date().toISOString();
    const fm: Frontmatter = { id: generateId(), tags: [], created: now, modified: now };
    const content = serializeFrontmatter(fm, `# ${freeTitle}\n\n`);
    await writeAttributed(ctx, fileName, content);
    return index.addOrRefresh(vaultFS, fileName);
  });
}

/** Renames a note. Throws NoteExistsError if another file already has the new name. */
export async function renameNote(
  ctx: VaultOpsContext,
  relativePath: string,
  newTitle: string,
): Promise<{ renamed: NoteRecord; propagated: NoteRecord[] }> {
  const { vaultFS, index } = ctx;
  const oldTitle = posixBasename(relativePath, '.md');
  const dir = posixDirname(relativePath);
  const newFileName = `${sanitizeTitle(newTitle)}.md`;
  const newRelPath = dir === '.' ? newFileName : posixJoin(dir, newFileName);
  if (newRelPath === relativePath) {
    return { renamed: await index.addOrRefresh(vaultFS, relativePath), propagated: [] };
  }
  const { renamed, relinked } = await nameLock(vaultFS, ALL_NAMES, async () => {
    // Any other entry that folds to the same name collides; the note's own entry
    // does not, so case-only renames stay possible.
    const ownName = posixBasename(relativePath);
    const entries = await vaultFS.listDirectory(dir === '.' ? '' : dir);
    const collides = entries.some(
      (e) => e.name !== ownName && foldFileName(e.name) === foldFileName(newFileName),
    );
    if (collides) throw new NoteExistsError(newTitle);

    await noteLock(vaultFS, relativePath, async () => {
      const id = index.getNoteByPath(relativePath)?.id;
      await vaultFS.renameFile(relativePath, newRelPath);
      index.removeByPath(relativePath);
      await index.addOrRefresh(vaultFS, newRelPath, id);
    });
    const changed = await moveAttachments(ctx, relativePath, newRelPath);
    return {
      renamed: index.getNoteByPath(newRelPath)!,
      relinked: changed.filter((n) => n.path !== newRelPath),
    };
  });
  const propagated = await propagateRename(ctx, oldTitle, renamed.title);
  const seen = new Set(propagated.map((n) => n.path));
  return { renamed, propagated: [...propagated, ...relinked.filter((n) => !seen.has(n.path))] };
}

/** Folder next to a note that holds its attachments (ADR-0005). */
function attachmentDir(notePath: string): string {
  return notePath.replace(/\.md$/, '');
}

async function isEmptyDir(vaultFS: VaultFS, dir: string): Promise<boolean> {
  try {
    return (await vaultFS.listDirectory(dir)).length === 0;
  } catch {
    return true;
  }
}

/**
 * Renames the attachment folder along with its note and rewrites the links
 * into it. The folder stays where it is, with all links still valid, when it
 * also contains notes or when the new name is taken.
 * Returns the records of the notes whose links were rewritten.
 */
async function moveAttachments(
  ctx: VaultOpsContext,
  oldNotePath: string,
  newNotePath: string,
): Promise<NoteRecord[]> {
  const { vaultFS, index } = ctx;
  const oldDir = attachmentDir(oldNotePath);
  const newDir = attachmentDir(newNotePath);
  if (await isEmptyDir(vaultFS, oldDir)) return [];
  if (!(await isEmptyDir(vaultFS, newDir))) return [];
  const notes = index.getAllNotes();
  if (notes.some((n) => n.path.startsWith(`${oldDir}/`))) return [];
  try {
    await vaultFS.renameFile(oldDir, newDir);
  } catch (err) {
    console.warn(`Could not rename attachment folder ${oldDir}:`, err);
    return [];
  }

  const relink = async (notePath: string): Promise<NoteRecord | null> => {
    const content = await vaultFS.readFile(notePath);
    const movedLink = (path: string) =>
      encodeLinkPath(relativeTo(notePath, newDir + path.slice(oldDir.length)));
    const replaced = rewriteLinkDestinations(content, (href) => {
      // Like readImage: earlier versions wrote vault-relative links.
      for (const base of [notePath, '']) {
        const target = resolveLinkTarget(base, href);
        if (target.kind !== 'vault' || !target.path.startsWith(`${oldDir}/`)) continue;
        return movedLink(target.path) + (/[?#].*$/s.exec(href)?.[0] ?? '');
      }
      return null;
    })
      // They also left spaces unencoded, which does not read as a link.
      .split(`](${oldDir}/`)
      .map((part, i) => {
        const file = i > 0 && /\s/.test(oldDir) ? /^[^\s()]+(?=\))/.exec(part)?.[0] : undefined;
        if (file) return `](${movedLink(`${oldDir}/${file}`)}${part.slice(file.length)}`;
        return i > 0 ? `](${oldDir}/${part}` : part;
      })
      .join('');
    if (replaced === content) return null;
    await writeAttributed(ctx, notePath, replaced);
    return index.addOrRefresh(vaultFS, notePath);
  };

  const relinked: NoteRecord[] = [];
  for (const note of notes) {
    try {
      const record = await noteLock(vaultFS, note.path, () => relink(note.path));
      if (record) relinked.push(record);
    } catch {
      // File may have been deleted concurrently — skip
    }
  }
  return relinked;
}

/** Path of a vault file as seen from the folder of a note. */
function relativeTo(notePath: string, target: string): string {
  const dir = posixDirname(notePath);
  const from = dir === '.' ? [] : dir.split('/');
  const to = target.split('/');
  while (from.length > 0 && to.length > 1 && from[0] === to[0]) {
    from.shift();
    to.shift();
  }
  return '../'.repeat(from.length) + to.join('/');
}

export async function propagateRename(
  ctx: VaultOpsContext,
  oldTitle: string,
  newTitle: string,
): Promise<NoteRecord[]> {
  const { vaultFS, index } = ctx;
  const notesWithLink = index
    .getAllNotes()
    .filter((n) => n.outlinks.some((l) => l.targetTitle.toLowerCase() === oldTitle.toLowerCase()));

  const updated = await Promise.all(
    notesWithLink.map(async (note) => {
      try {
        return await noteLock(vaultFS, note.path, async () => {
          const content = await vaultFS.readFile(note.path);
          const replaced = replaceWikiLinkTarget(content, oldTitle, newTitle);
          if (replaced === content) return null;
          await writeAttributed(ctx, note.path, replaced);
          return index.addOrRefresh(vaultFS, note.path);
        });
      } catch {
        // File may have been deleted concurrently — skip
      }
      return null;
    })
  );

  return updated.filter((r): r is NoteRecord => r !== null);
}

export async function updateFrontmatter(
  ctx: VaultOpsContext,
  relativePath: string,
  patch: Partial<{ tags: string[]; emoji: string | null }>,
): Promise<NoteRecord> {
  const { vaultFS, index } = ctx;
  return noteLock(vaultFS, relativePath, async () => {
    const raw = await vaultFS.readFile(relativePath);
    const { frontmatter, body } = parseFrontmatter(raw);

    const merged = { ...frontmatter };
    if (patch.tags !== undefined) merged.tags = [...new Set(patch.tags)];
    if (patch.emoji !== undefined) merged.emoji = patch.emoji ?? undefined;
    merged.modified = new Date().toISOString();

    await writeAttributed(ctx, relativePath, serializeFrontmatter(merged, body));
    return index.addOrRefresh(vaultFS, relativePath);
  });
}

export async function deleteNote(ctx: VaultOpsContext, relativePath: string): Promise<void> {
  const { vaultFS, index } = ctx;
  await noteLock(vaultFS, relativePath, async () => {
    await vaultFS.deleteFile(relativePath);
    index.removeByPath(relativePath);
  });
}

/**
 * Stores an image in the attachment folder of a note. Returns the destination
 * to write into the note: relative to it and encoded for Markdown.
 */
export async function saveImage(
  ctx: VaultOpsContext,
  base64: string,
  ext: string,
  activeRelativePath: string,
): Promise<string> {
  const { vaultFS, generateId } = ctx;
  const siblingDir = attachmentDir(activeRelativePath);
  await vaultFS.mkdir(siblingDir);
  const relPath = posixJoin(siblingDir, `${generateId()}.${ext}`);
  await vaultFS.writeBinaryFile(relPath, base64);
  return encodeLinkPath(relativeTo(activeRelativePath, relPath));
}

const IMAGE_MIME_TYPES: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  avif: 'image/avif',
  bmp: 'image/bmp',
  ico: 'image/x-icon',
  svg: 'image/svg+xml',
};

export interface VaultImage {
  base64: string;
  mime: string;
}

/**
 * Reads the image a note refers to. Never leaves the vault. Besides
 * note-relative links it understands the vault-relative ones that earlier
 * versions wrote. Returns null when there is no such image.
 */
export async function readImage(
  ctx: VaultOpsContext,
  notePath: string,
  src: string,
): Promise<VaultImage | null> {
  for (const base of [notePath, '']) {
    const target = resolveLinkTarget(base, src);
    if (target.kind !== 'vault') continue;
    const mime = IMAGE_MIME_TYPES[target.path.split('.').pop()!.toLowerCase()];
    if (!mime) return null;
    try {
      return { base64: await ctx.vaultFS.readBinaryFile(target.path), mime };
    } catch {
      // Not there — try the next base.
    }
  }
  return null;
}

export async function resolveConflict(
  ctx: VaultOpsContext,
  notePath: string,
  conflictFilePath: string,
  mergedContent: string,
): Promise<NoteRecord> {
  const { vaultFS, index } = ctx;
  const record = await noteLock(vaultFS, notePath, async () => {
    await writeAttributed(ctx, notePath, mergedContent);
    return index.addOrRefresh(vaultFS, notePath);
  });
  await vaultFS.deleteFile(conflictFilePath);
  return record;
}

export async function createConflictFromExternal(
  ctx: VaultOpsContext,
  notePath: string,
  timestamp: string,
): Promise<ConflictRecord> {
  const { vaultFS, index } = ctx;
  const conflictRelPath = await freeConflictPath(notePath, timestamp, (p) => vaultFS.exists(p));
  const externalContent = await vaultFS.readFile(notePath);
  await writeAttributed(ctx, conflictRelPath, externalContent);
  const note = index.getNoteByPath(notePath);
  return {
    noteId: note?.id ?? '',
    notePath,
    conflictFilePath: conflictRelPath,
    detectedAt: new Date(),
  };
}

export interface ConflictScanEntry {
  conflictRelPath: string;
  record: ConflictRecord;
}

export async function scanExistingConflicts(ctx: VaultOpsContext): Promise<ConflictScanEntry[]> {
  const { vaultFS, index } = ctx;
  const results: ConflictScanEntry[] = [];
  await walkForConflicts(vaultFS, '', index, results);
  return results;
}

async function walkForConflicts(
  vaultFS: VaultFS,
  dir: string,
  index: VaultIndex,
  results: ConflictScanEntry[],
): Promise<void> {
  let entries;
  try {
    entries = await vaultFS.listDirectory(dir);
  } catch {
    return;
  }
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue;
    if (entry.isDirectory) {
      await walkForConflicts(vaultFS, entry.path, index, results);
    } else if (entry.name.endsWith('.md') && isConflictFile(entry.name)) {
      const primaryRelPath = primaryPathForConflict(entry.path) ?? entry.path;
      const note = index.getNoteByPath(primaryRelPath);
      results.push({
        conflictRelPath: entry.path,
        record: {
          noteId: note?.id ?? '',
          notePath: primaryRelPath,
          conflictFilePath: entry.path,
          detectedAt: new Date(),
        },
      });
    }
  }
}
