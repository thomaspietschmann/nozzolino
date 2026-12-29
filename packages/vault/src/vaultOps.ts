import {
  parseFrontmatter,
  serializeFrontmatter,
  replaceWikiLinkTarget,
  posixJoin,
  posixBasename,
  posixDirname,
} from '@notes-app/common';
import type { Frontmatter, NoteRecord, ConflictRecord } from '@notes-app/common';
import { isConflictFile, primaryPathForConflict, makeConflictFilename } from '@notes-app/sync';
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
  const renamed = await nameLock(vaultFS, ALL_NAMES, async () => {
    // Any other entry that folds to the same name collides; the note's own entry
    // does not, so case-only renames stay possible.
    const ownName = posixBasename(relativePath);
    const entries = await vaultFS.listDirectory(dir === '.' ? '' : dir);
    const collides = entries.some(
      (e) => e.name !== ownName && foldFileName(e.name) === foldFileName(newFileName),
    );
    if (collides) throw new NoteExistsError(newTitle);

    return noteLock(vaultFS, relativePath, async () => {
      const id = index.getNoteByPath(relativePath)?.id;
      await vaultFS.renameFile(relativePath, newRelPath);
      index.removeByPath(relativePath);
      return index.addOrRefresh(vaultFS, newRelPath, id);
    });
  });
  const propagated = await propagateRename(ctx, oldTitle, renamed.title);
  return { renamed, propagated };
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

export async function saveImage(
  ctx: VaultOpsContext,
  base64: string,
  ext: string,
  activeRelativePath: string,
): Promise<string> {
  const { vaultFS, generateId } = ctx;
  const noteStem = posixBasename(activeRelativePath, '.md');
  const noteDir = posixDirname(activeRelativePath);
  const siblingDir = noteDir === '.' ? noteStem : posixJoin(noteDir, noteStem);
  await vaultFS.mkdir(siblingDir);
  const fileName = `${generateId()}.${ext}`;
  const relPath = posixJoin(siblingDir, fileName);
  await vaultFS.writeBinaryFile(relPath, base64);
  return relPath;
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
  const primaryStem = posixBasename(notePath, '.md');
  const noteDir = posixDirname(notePath);
  const conflictFilename = makeConflictFilename(primaryStem, timestamp);
  const conflictRelPath = noteDir === '.' ? conflictFilename : posixJoin(noteDir, conflictFilename);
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
