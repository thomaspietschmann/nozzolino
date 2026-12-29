import { posixBasename, posixDirname, posixJoin } from '@notes-app/common';
import type { VaultFS } from '@notes-app/vault';
import type { ImportSource } from './ImportSource.js';
import type {
  AnytypeObject,
  PreparedNote,
  ImportSummary,
  PreparedAttachment,
  RenamedFile,
} from './model.js';
import { parseAnytypeBundle } from './anytypeMarkdownParser.js';
import { mapObjects } from './mapAnytype.js';
import {
  encodeLinkDestination,
  listVaultPaths,
  normalizeRelative,
  pathKey,
  safeDecode,
} from './naming.js';

export interface PrepareOptions {
  /** Target vault. Names are allocated around the files it already contains. */
  vaultFS?: VaultFS;
}

/**
 * Parse and map an Anytype import bundle into vault-ready notes and attachments.
 * This is a pure "preview" step — no vault writes occur.
 *
 * Attachments are deduplicated, read as binary from the source and
 * base64-encoded so they can be written verbatim via `writeBinaryFile`.
 * A link is only rewritten when its file has to be stored under another path.
 */
export async function prepareImport(
  source: ImportSource,
  options: PrepareOptions = {}
): Promise<{ notes: PreparedNote[]; attachments: PreparedAttachment[]; summary: ImportSummary }> {
  const objects = await parseAnytypeBundle(source);
  const { vaultFS } = options;
  const existing = vaultFS ? await listVaultPaths(vaultFS) : [];

  const planned = await planAttachments(source, objects, existing, vaultFS);

  // Wikilinks resolve by title across folders, so every existing note name is taken.
  const takenStems = new Set(
    existing
      .filter((p) => p.toLowerCase().endsWith('.md'))
      .map((p) => pathKey(posixBasename(p).slice(0, -3)))
  );
  const { notes, summary } = mapObjects(planned.objects, takenStems);

  return {
    notes,
    attachments: planned.attachments,
    summary: {
      ...summary,
      attachmentCount: planned.attachments.length,
      renamed: [...summary.renamed, ...planned.renamed],
      skipped: planned.skipped,
      missingAttachments: planned.missing,
    },
  };
}

/** Read the referenced files and choose where each one goes in the vault. */
async function planAttachments(
  source: ImportSource,
  objects: AnytypeObject[],
  existing: string[],
  vaultFS: VaultFS | undefined
) {
  const sourceFiles = new Map(source.list().map((p) => [p.normalize('NFC'), p]));
  const existingByKey = new Map(existing.map((p) => [pathKey(p), p]));
  const allocated = new Set<string>();
  const targets = new Map<string, string>(); // source file + wanted path → vault path

  const attachments: PreparedAttachment[] = [];
  const renamed: RenamedFile[] = [];
  const skipped: string[] = [];
  const missing = new Set<string>();

  async function isSameFile(path: string, base64: string): Promise<boolean> {
    try {
      return (await vaultFS!.readBinaryFile(path)).replace(/\s/g, '') === base64;
    } catch {
      return false; // e.g. a folder of that name
    }
  }

  async function allocate(wanted: string, base64: string): Promise<string> {
    const dir = posixDirname(wanted);
    const name = posixBasename(wanted);
    const dot = name.lastIndexOf('.');
    const stem = dot > 0 ? name.slice(0, dot) : name;
    const ext = dot > 0 ? name.slice(dot) : '';

    for (let n = 1; ; n++) {
      const candidate = posixJoin(dir === '.' ? '' : dir, `${stem}${n > 1 ? ` ${n}` : ''}${ext}`);
      const present = existingByKey.get(pathKey(candidate));
      if (present !== undefined && (await isSameFile(present, base64))) {
        skipped.push(present);
        return present;
      }
      if (present === undefined && !allocated.has(pathKey(candidate))) {
        allocated.add(pathKey(candidate));
        attachments.push({ vaultPath: candidate, base64 });
        if (candidate !== wanted) renamed.push({ from: wanted, to: candidate });
        return candidate;
      }
    }
  }

  const rewritten: AnytypeObject[] = [];
  for (const obj of objects) {
    let { body } = obj;
    for (const ref of new Set(obj.attachments.map((a) => a.ref))) {
      const decoded = safeDecode(ref);
      const asWritten = normalizeRelative(decoded);
      // Look next to the referencing note first, then at the bundle root
      const found = [normalizeRelative(posixJoin(posixDirname(obj.sourcePath), decoded)), asWritten]
        .map((p) => (p === null ? undefined : sourceFiles.get(p.normalize('NFC'))))
        .find((p) => p !== undefined);
      if (found === undefined) {
        missing.add(decoded);
        continue;
      }

      // Notes land in the vault root, so the link as written must stay valid from there
      const wanted = asWritten ?? found;
      const key = `${found}\0${wanted}`;
      let target = targets.get(key);
      if (target === undefined) {
        const base64 = Buffer.from(await source.readBinary(found)).toString('base64');
        target = await allocate(wanted, base64);
        targets.set(key, target);
      }

      if (target !== asWritten) {
        const destination = encodeLinkDestination(target);
        body = body
          .split(`](${ref})`)
          .join(`](${destination})`)
          .split(`](${ref} "`)
          .join(`](${destination} "`);
      }
    }
    rewritten.push({ ...obj, body });
  }

  return { objects: rewritten, attachments, renamed, skipped, missing: [...missing] };
}
