import { posixBasename, posixDirname } from '@notes-app/common';
import type { NoteRecord } from '@notes-app/common';
import { SYNCTHING_CONFLICT_INFIX } from '@notes-app/common';
import type { VaultFS } from './VaultFS.js';
import { scanVault } from './VaultScanner.js';
import { generateId, parseNote } from './NoteParser.js';

export interface VaultIndex {
  getAllNotes(): NoteRecord[];
  getNoteById(id: string): NoteRecord | undefined;
  getNoteByTitle(title: string): NoteRecord | undefined;
  getNoteByPath(relativePath: string): NoteRecord | undefined;
  getBacklinks(noteId: string): NoteRecord[];
  /** Returns every distinct relationship type used in outlinks across the vault. */
  getRelationshipTypes(): string[];
  updateNote(record: NoteRecord): void;
  removeByPath(relativePath: string): void;
  /**
   * Re-parses a file. A file without a frontmatter id keeps the id it is already
   * indexed under; `fallbackId` is used when the path is not indexed yet. The same goes
   * for a file whose id belongs to another existing file, i.e. a copy of that note.
   */
  addOrRefresh(vaultFS: VaultFS, relativePath: string, fallbackId?: string): Promise<NoteRecord>;
}

/** Like exists(), but the name must match in case too: after "a.md" → "A.md" the old one is gone. */
async function existsExactly(vaultFS: VaultFS, path: string): Promise<boolean> {
  try {
    const dir = posixDirname(path);
    const entries = await vaultFS.listDirectory(dir === '.' ? '' : dir);
    return entries.some((e) => e.name === posixBasename(path));
  } catch {
    return false;
  }
}

export async function buildVaultIndex(vaultFS: VaultFS): Promise<VaultIndex> {
  const byId = new Map<string, NoteRecord>();
  const byTitle = new Map<string, NoteRecord>();
  const byPath = new Map<string, NoteRecord>();

  const paths = await scanVault(vaultFS);
  // Of several files with the same id, the shortest name is taken for the original
  // ("Note.md" before "Note copy.md"). The order must not depend on read timing.
  paths.sort((a, b) => a.length - b.length || (a < b ? -1 : 1));
  const records = await Promise.all(
    // Skip unreadable files silently
    paths.map((relPath) => parseNote(vaultFS, relPath).catch(() => null))
  );
  for (const record of records) {
    if (!record) continue;
    const unique = byId.has(record.id) ? { ...record, id: generateId() } : record;
    indexRecord(unique, byId, byTitle, byPath);
  }

  function indexRecord(
    record: NoteRecord,
    idMap: Map<string, NoteRecord>,
    titleMap: Map<string, NoteRecord>,
    pathMap: Map<string, NoteRecord>
  ) {
    idMap.set(record.id, record);
    titleMap.set(record.title.toLowerCase(), record);
    pathMap.set(record.path, record);
  }

  /**
   * Gives the record an id of its own if another file already has that id. Only in memory:
   * the next save writes it. If the other file is gone, this one was renamed and keeps the id.
   */
  async function withOwnId(
    vaultFS: VaultFS,
    record: NoteRecord,
    fallbackId: string | undefined,
  ): Promise<NoteRecord> {
    let verified: string | null = null;
    for (;;) {
      const owner = byId.get(record.id);
      if (!owner || owner.path === record.path) return record;
      if (owner.path === verified) {
        const own = [byPath.get(record.path)?.id, fallbackId].find(
          (id) => id !== undefined && id !== record.id && (byId.get(id)?.path ?? record.path) === record.path,
        );
        return { ...record, id: own ?? generateId() };
      }
      if (!(await existsExactly(vaultFS, owner.path))) return record;
      // The index may have changed meanwhile, so look again before deciding.
      verified = owner.path;
    }
  }

  return {
    getAllNotes(): NoteRecord[] {
      return [...byId.values()];
    },

    getNoteById(id: string): NoteRecord | undefined {
      return byId.get(id);
    },

    getNoteByTitle(title: string): NoteRecord | undefined {
      return byTitle.get(title.toLowerCase());
    },

    getNoteByPath(relativePath: string): NoteRecord | undefined {
      return byPath.get(relativePath);
    },

    getBacklinks(noteId: string): NoteRecord[] {
      const target = byId.get(noteId);
      if (!target) return [];
      return [...byId.values()].filter((n) =>
        n.outlinks.some((l) => l.targetTitle.toLowerCase() === target.title.toLowerCase())
      );
    },

    getRelationshipTypes(): string[] {
      const seen = new Set<string>();
      for (const note of byId.values()) {
        for (const link of note.outlinks) {
          if (link.relationshipType) seen.add(link.relationshipType);
        }
      }
      return [...seen].sort();
    },

    updateNote(record: NoteRecord): void {
      const old = byId.get(record.id);
      if (old) {
        byTitle.delete(old.title.toLowerCase());
        byPath.delete(old.path);
      }
      indexRecord(record, byId, byTitle, byPath);
    },

    removeByPath(relativePath: string): void {
      const record = byPath.get(relativePath);
      if (!record) return;
      // The same id/title may already be indexed under a new path (external rename).
      const titleKey = record.title.toLowerCase();
      if (byId.get(record.id) === record) byId.delete(record.id);
      if (byTitle.get(titleKey) === record) byTitle.delete(titleKey);
      byPath.delete(relativePath);
    },

    async addOrRefresh(
      vaultFS: VaultFS,
      relativePath: string,
      fallbackId?: string,
    ): Promise<NoteRecord> {
      // Conflict copies must never enter the note index
      if (posixBasename(relativePath).includes(SYNCTHING_CONFLICT_INFIX)) {
        throw new Error(`Refusing to index conflict file: ${relativePath}`);
      }
      const record = await parseNote(
        vaultFS,
        relativePath,
        () => byPath.get(relativePath)?.id ?? fallbackId,
      );
      const unique = await withOwnId(vaultFS, record, fallbackId);
      const existing = byPath.get(record.path);
      if (existing && existing.id !== unique.id) {
        if (byId.get(existing.id) === existing) byId.delete(existing.id);
        byTitle.delete(existing.title.toLowerCase());
      }
      indexRecord(unique, byId, byTitle, byPath);
      return unique;
    },
  };
}
