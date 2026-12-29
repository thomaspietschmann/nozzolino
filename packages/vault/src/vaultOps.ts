import {
  parseFrontmatter,
  serializeFrontmatter,
  replaceWikiLinkTarget,
  posixJoin,
  posixBasename,
  posixDirname,
  attachmentDir,
  encodeLinkPath,
  relativeTo,
  relinkMovedFolder,
  resolveLinkTarget,
} from '@notes-app/common';
import type { ConflictResolution, Frontmatter, NoteRecord, ConflictRecord } from '@notes-app/common';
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
/** Serialises picking a free conflict file name and writing it. */
const conflictLock = createPathLock();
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

/**
 * Copies `content`, the version of a note that is about to be replaced, to a conflict file.
 * Locked per note, so two copies made within the same second get different names.
 */
async function keepAsConflict(
  ctx: VaultOpsContext,
  notePath: string,
  content: string,
  timestamp = new Date().toISOString(),
): Promise<ConflictRecord> {
  const { vaultFS, index } = ctx;
  const conflictFilePath = await conflictLock(vaultFS, notePath, async () => {
    const free = await freeConflictPath(notePath, timestamp, (p) => vaultFS.exists(p));
    await writeAttributed(ctx, free, content);
    return free;
  });
  return {
    noteId: index.getNoteByPath(notePath)?.id ?? '',
    notePath,
    conflictFilePath,
    detectedAt: new Date(),
  };
}

/** Content of a file, or null if it does not exist. Throws if it exists but is unreadable. */
async function readIfExists(vaultFS: VaultFS, path: string): Promise<string | null> {
  try {
    return await vaultFS.readFile(path);
  } catch (err) {
    if (await vaultFS.exists(path)) throw err;
    return null;
  }
}

/**
 * Saves the body of a note and keeps its frontmatter.
 *
 * `baseBody` is the body the edit started from. If the file has another body by now
 * (sync pull or external edit the editor has not seen yet), that version is kept as a
 * conflict copy, whose record is returned (ADR-0010, case 2).
 */
/** Whether the id in a file belongs to another note, i.e. the file is a copy of that note. */
function isDuplicateId(ctx: VaultOpsContext, path: string, raw: string | null): boolean {
  const id = raw === null ? undefined : parseFrontmatter(raw).frontmatter.id;
  const owner = id === undefined ? undefined : ctx.index.getNoteById(id);
  const own = ctx.index.getNoteByPath(path);
  return owner !== undefined && owner.path !== path && own !== undefined && own.id !== id;
}

export async function writeNote(
  ctx: VaultOpsContext,
  relativePath: string,
  body: string,
  baseBody?: string,
): Promise<ConflictRecord | null> {
  const { vaultFS, index, generateId } = ctx;
  return noteLock(vaultFS, relativePath, async () => {
    // null: new file. An existing file that cannot be read must not lose its
    // frontmatter, so that fails instead.
    const rawExisting = await readIfExists(vaultFS, relativePath);
    let conflict: ConflictRecord | null = null;
    if (rawExisting !== null && baseBody !== undefined) {
      const current = parseFrontmatter(rawExisting).body;
      if (current !== baseBody && current !== body) {
        conflict = await keepAsConflict(ctx, relativePath, rawExisting);
      }
    }
    const inMemoryId = index.getNoteByPath(relativePath)?.id ?? generateId();
    const merged = mergeForSave(rawExisting, body, {
      id: inMemoryId,
      replaceId: isDuplicateId(ctx, relativePath, rawExisting),
    });
    await writeAttributed(ctx, relativePath, merged);
    await index.addOrRefresh(vaultFS, relativePath);
    return conflict;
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

export interface RenameResult {
  renamed: NoteRecord;
  /** Notes (possibly the renamed one too) whose links were rewritten. */
  propagated: NoteRecord[];
  /** Whether the attachment folder was renamed along with the note. */
  attachmentsMoved: boolean;
}

/** Renames a note. Throws NoteExistsError if another file already has the new name. */
export async function renameNote(
  ctx: VaultOpsContext,
  relativePath: string,
  newTitle: string,
): Promise<RenameResult> {
  const { vaultFS, index } = ctx;
  const oldTitle = posixBasename(relativePath, '.md');
  const dir = posixDirname(relativePath);
  const newFileName = `${sanitizeTitle(newTitle)}.md`;
  const newRelPath = dir === '.' ? newFileName : posixJoin(dir, newFileName);
  if (newRelPath === relativePath) {
    const renamed = await index.addOrRefresh(vaultFS, relativePath);
    return { renamed, propagated: [], attachmentsMoved: false };
  }
  const { renamed, relinked, attachmentsMoved } = await nameLock(vaultFS, ALL_NAMES, async () => {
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
      relinked: (changed ?? []).filter((n) => n.path !== newRelPath),
      attachmentsMoved: changed !== null,
    };
  });
  const propagated = await propagateRename(ctx, oldTitle, renamed.title);
  const seen = new Set(propagated.map((n) => n.path));
  return {
    renamed,
    propagated: [...propagated, ...relinked.filter((n) => !seen.has(n.path))],
    attachmentsMoved,
  };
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
 * Returns the records of the notes whose links were rewritten, or null if it was not moved.
 */
async function moveAttachments(
  ctx: VaultOpsContext,
  oldNotePath: string,
  newNotePath: string,
): Promise<NoteRecord[] | null> {
  const { vaultFS, index } = ctx;
  const oldDir = attachmentDir(oldNotePath);
  const newDir = attachmentDir(newNotePath);
  if (await isEmptyDir(vaultFS, oldDir)) return null;
  // Compare exact names: where case is ignored, both names open the same folder.
  const parent = posixDirname(oldDir);
  const names = (await vaultFS.listDirectory(parent === '.' ? '' : parent)).map((e) => e.name);
  if (!names.includes(posixBasename(oldDir))) return null;
  const caseOnly =
    foldFileName(oldDir) === foldFileName(newDir) && !names.includes(posixBasename(newDir));
  if (!caseOnly && !(await isEmptyDir(vaultFS, newDir))) return null;
  const notes = index.getAllNotes();
  if (notes.some((n) => n.path.startsWith(`${oldDir}/`))) return null;
  try {
    await vaultFS.renameFile(oldDir, newDir);
  } catch (err) {
    console.warn(`Could not rename attachment folder ${oldDir}:`, err);
    return null;
  }

  const relink = async (notePath: string): Promise<NoteRecord | null> => {
    const content = await vaultFS.readFile(notePath);
    const replaced = relinkMovedFolder(content, notePath, oldDir, newDir);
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
    if (isDuplicateId(ctx, relativePath, raw)) merged.id = index.getNoteByPath(relativePath)!.id;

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
  /** File content the merge was based on; a newer version is kept as another conflict copy. */
  base?: string,
): Promise<ConflictResolution> {
  const { vaultFS, index } = ctx;
  const resolution = await noteLock(vaultFS, notePath, async () => {
    const current = base === undefined ? null : await readIfExists(vaultFS, notePath);
    const conflict =
      current !== null && current !== base && current !== mergedContent
        ? await keepAsConflict(ctx, notePath, current)
        : null;
    await writeAttributed(ctx, notePath, mergedContent);
    return { record: await index.addOrRefresh(vaultFS, notePath), conflict };
  });
  // Another device may have resolved the conflict meanwhile; its copy is gone then.
  if (await vaultFS.exists(conflictFilePath)) await vaultFS.deleteFile(conflictFilePath);
  return resolution;
}

export async function createConflictFromExternal(
  ctx: VaultOpsContext,
  notePath: string,
  timestamp: string,
): Promise<ConflictRecord> {
  const { vaultFS } = ctx;
  return noteLock(vaultFS, notePath, async () =>
    keepAsConflict(ctx, notePath, await vaultFS.readFile(notePath), timestamp),
  );
}

// ─── File access of the sync engines ──────────────────────────────────────────

/** Thrown when a note was saved after the sync engine looked at it. */
export class NoteChangedError extends Error {
  constructor(path: string) {
    super(`${path}: changed during the sync pass`);
    this.name = 'NoteChangedError';
  }
}

async function assertUnchanged(
  vaultFS: VaultFS,
  path: string,
  expected: string | null | undefined,
): Promise<void> {
  if (expected === undefined) return;
  if ((await readIfExists(vaultFS, path)) !== expected) throw new NoteChangedError(path);
}

/**
 * Puts a synced version in place. Waits for a running save, then throws NoteChangedError
 * if the file is not `expected` (null: absent) any more; the next pass sorts that out.
 */
export async function writeSyncedNote(
  ctx: VaultOpsContext,
  path: string,
  content: string,
  expected?: string | null,
): Promise<void> {
  await noteLock(ctx.vaultFS, path, async () => {
    await assertUnchanged(ctx.vaultFS, path, expected);
    await writeAttributed(ctx, path, content);
  });
}

/** Deletes a file that was deleted on the server, under the same condition. */
export async function deleteSyncedFile(
  ctx: VaultOpsContext,
  path: string,
  expected?: string,
): Promise<void> {
  await noteLock(ctx.vaultFS, path, async () => {
    await assertUnchanged(ctx.vaultFS, path, expected);
    await ctx.vaultFS.deleteFile(path);
  });
}

/**
 * Removes a note from the index after its file was deleted. Returns false and changes
 * nothing if a save of the open note has brought the file back.
 */
export async function forgetDeletedNote(ctx: VaultOpsContext, path: string): Promise<boolean> {
  return noteLock(ctx.vaultFS, path, async () => {
    if (await ctx.vaultFS.exists(path)) return false;
    ctx.index.removeByPath(path);
    return true;
  });
}

/** Keeps the local version of a note as a conflict copy and puts the server version in place. */
export async function acceptServerVersion(
  ctx: VaultOpsContext,
  path: string,
  content: string,
): Promise<{ conflict: ConflictRecord; record: NoteRecord }> {
  const { vaultFS, index } = ctx;
  return noteLock(vaultFS, path, async () => {
    const conflict = await keepAsConflict(ctx, path, await vaultFS.readFile(path));
    await writeAttributed(ctx, path, content);
    return { conflict, record: await index.addOrRefresh(vaultFS, path) };
  });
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
