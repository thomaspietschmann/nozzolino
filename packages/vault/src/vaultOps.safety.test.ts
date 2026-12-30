import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtemp, readdir, rm } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { parseFrontmatter } from '@notes-app/common';
import type { VaultFS } from './VaultFS.js';
import { atomicWrite } from './atomicWrite.js';
import { MemoryVaultFS } from './MemoryVaultFS.js';
import { NodeVaultFS } from './NodeVaultFS.js';
import { buildVaultIndex } from './VaultIndex.js';
import {
  acceptServerVersion,
  createNote,
  deleteSyncedFile,
  renameNote,
  resolveConflict,
  updateFrontmatter,
  writeNote,
  writeSyncedNote,
  NoteChangedError,
  NoteExistsError,
  type VaultOpsContext,
} from './vaultOps.js';

let ids = 0;
async function makeCtx(vaultFS: VaultFS): Promise<VaultOpsContext> {
  return { vaultFS, index: await buildVaultIndex(vaultFS), generateId: () => `gen-${++ids}` };
}

describe('a save that fails at the last step', () => {
  it.each([
    [true, ['A.md']],
    // Android restores the note from this file, see VaultFiles.recover.
    [false, ['.A.md.tmp']],
  ])('with the note still there: %s', async (present, left) => {
    const vaultFS = new NodeVaultFS(dir);
    if (present) await vaultFS.writeFile('A.md', 'old');
    vaultFS.renameFile = () => Promise.reject(new Error('disk full'));
    await expect(atomicWrite(vaultFS, 'A.md', 'new')).rejects.toThrow('disk full');
    expect(await readdir(dir)).toEqual(left);
  });
});

const note = (id: string, body: string) => `---\nid: ${id}\ntags: []\n---\n${body}`;

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'vault-ops-'));
});
afterEach(() => rm(dir, { recursive: true, force: true }));

describe.each([
  ['MemoryVaultFS', () => new MemoryVaultFS()],
  ['NodeVaultFS', () => new NodeVaultFS(dir)],
] as [string, () => VaultFS][])('name collisions on %s', (_name, makeFS) => {
  it('createNote picks a free name instead of overwriting', async () => {
    const fs = makeFS();
    await fs.writeFile('Untitled.md', note('id-1', 'precious'));
    const ctx = await makeCtx(fs);

    const second = await createNote(ctx, 'Untitled');
    const third = await createNote(ctx, 'untitled');

    expect(second.path).toBe('Untitled 2.md');
    expect(second.title).toBe('Untitled 2');
    expect(second.bodyText).toBe('');
    expect(third.path).toBe('untitled 3.md');
    expect(await fs.readFile('Untitled.md')).toContain('precious');
  });

  it('createNote takes over the content of a file, but not its id', async () => {
    const fs = makeFS();
    const ctx = await makeCtx(fs);
    const content = '---\nid: other\ntags: [a]\ncreated: "2020-01-01T00:00:00.000Z"\nsource: mail\n---\ntext\n';
    const record = await createNote(ctx, 'Copy', '', content);
    expect(record).toMatchObject({ tags: ['a'], bodyText: 'text\n' });
    const saved = await fs.readFile('Copy.md');
    expect(saved).toContain('source: mail');
    expect(saved).toContain('2020-01-01');
    expect(saved).not.toContain('other');
    await createNote(ctx, 'Plain', '', 'just text\n');
    expect(await fs.readFile('Plain.md')).toMatch(/---\njust text\n$/);
    expect(await fs.readFile('Plain.md')).toContain('created: ');
  });

  it('createNote does not reuse a name when called twice at once', async () => {
    const ctx = await makeCtx(makeFS());
    const created = await Promise.all([createNote(ctx, 'New'), createNote(ctx, 'New')]);
    expect(created.map((r) => r.path).sort()).toEqual(['New 2.md', 'New.md']);
  });

  it('createNote does not overwrite a file that is missing from the index', async () => {
    const fs = makeFS();
    const ctx = await makeCtx(fs);
    await fs.writeFile('a-b.md', 'added behind our back');
    expect((await createNote(ctx, 'a/b')).path).toBe('a-b 2.md');
    expect(await fs.readFile('a-b.md')).toBe('added behind our back');
  });

  it('treats names as equal that only differ in full case folding (ß/ss)', async () => {
    const fs = makeFS();
    await fs.writeFile('Straße.md', note('id-1', 'precious'));
    await fs.writeFile('Other.md', note('id-2', 'other'));
    const ctx = await makeCtx(fs);
    expect((await createNote(ctx, 'Strasse')).path).toBe('Strasse 2.md');
    await expect(renameNote(ctx, 'Other.md', 'STRASSE')).rejects.toThrow(NoteExistsError);
    expect(await fs.readFile('Straße.md')).toContain('precious');
  });

  it('renameNote points links to the sanitized title', async () => {
    const fs = makeFS();
    await fs.writeFile('Old.md', note('id-1', 'text'));
    await fs.writeFile('Linker.md', note('id-2', 'see [[Old]]'));
    const ctx = await makeCtx(fs);
    const { renamed } = await renameNote(ctx, 'Old.md', 'a/b');
    expect(renamed.title).toBe('a-b');
    expect(await fs.readFile('Linker.md')).toContain('[[a-b]]');
  });

  it('renameNote rejects when another note has the target name', async () => {
    const fs = makeFS();
    await fs.writeFile('Untitled.md', note('id-1', 'precious'));
    await fs.writeFile('Other.md', note('id-2', 'other'));
    const ctx = await makeCtx(fs);

    await expect(renameNote(ctx, 'Other.md', 'untitled')).rejects.toThrow(NoteExistsError);

    expect(await fs.readFile('Untitled.md')).toContain('precious');
    expect(await fs.readFile('Other.md')).toContain('other');
    expect(ctx.index.getNoteByPath('Other.md')?.id).toBe('id-2');
  });

  it('renameNote allows a case-only rename and a rename to the same name', async () => {
    const fs = makeFS();
    await fs.writeFile('todo.md', note('id-1', 'text'));
    const ctx = await makeCtx(fs);
    expect((await renameNote(ctx, 'todo.md', 'Todo')).renamed.path).toBe('Todo.md');
    expect((await renameNote(ctx, 'Todo.md', 'Todo')).renamed.id).toBe('id-1');
    expect((await fs.listDirectory('')).map((e) => e.name)).toEqual(['Todo.md']);
  });

  it('concurrent writeNote calls on one path all succeed and the last one wins', async () => {
    const fs = makeFS();
    const ctx = await makeCtx(fs);
    await Promise.all(['one', 'two', 'three'].map((b) => writeNote(ctx, 'n.md', b)));
    expect(parseFrontmatter(await fs.readFile('n.md')).body).toBe('three');
  });

  it('a tag change racing a save keeps both', async () => {
    const fs = makeFS();
    await fs.writeFile('n.md', note('id-1', 'old'));
    const ctx = await makeCtx(fs);
    await Promise.all([
      updateFrontmatter(ctx, 'n.md', { tags: ['t'] }),
      writeNote(ctx, 'n.md', 'new'),
    ]);
    const { frontmatter, body } = parseFrontmatter(await fs.readFile('n.md'));
    expect(frontmatter.tags).toEqual(['t']);
    expect(body).toBe('new');
  });
});

describe('notes without a frontmatter id', () => {
  it('keep their id across refresh and rename', async () => {
    const fs = new MemoryVaultFS();
    fs.seed('plain.md', 'no frontmatter');
    const ctx = await makeCtx(fs);
    const id = ctx.index.getNoteByPath('plain.md')!.id;

    expect((await ctx.index.addOrRefresh(fs, 'plain.md')).id).toBe(id);
    expect((await renameNote(ctx, 'plain.md', 'Renamed')).renamed.id).toBe(id);

    await writeNote(ctx, 'Renamed.md', 'edited');
    expect(parseFrontmatter(await fs.readFile('Renamed.md')).frontmatter.id).toBe(id);
  });
});

describe('unusual files', () => {
  it('indexes a note with invalid YAML', async () => {
    const fs = new MemoryVaultFS();
    fs.seed('Bad.md', '---\ntitle: a: b\n---\nbody');
    const { index } = await makeCtx(fs);
    expect(index.getNoteByPath('Bad.md')?.bodyText).toContain('title: a: b');
  });

  it('writeNote fails instead of dropping the frontmatter of an unreadable file', async () => {
    const fs = new MemoryVaultFS();
    fs.seed('n.md', note('id-1', 'text'));
    const ctx = await makeCtx(fs);
    const read = fs.readFile.bind(fs);
    fs.readFile = () => Promise.reject(new Error('EIO'));
    await expect(writeNote(ctx, 'n.md', 'new')).rejects.toThrow('EIO');
    expect(await read('n.md')).toContain('id-1');
  });

  it('removing the old path after an external rename keeps the renamed note', async () => {
    const fs = new MemoryVaultFS();
    fs.seed('Old.md', note('id-1', 'text'));
    const { index } = await makeCtx(fs);
    await fs.renameFile('Old.md', 'New.md');
    await index.addOrRefresh(fs, 'New.md');
    index.removeByPath('Old.md');
    expect(index.getNoteById('id-1')?.path).toBe('New.md');
  });
});

describe.each([
  ['MemoryVaultFS', () => new MemoryVaultFS()],
  ['NodeVaultFS', () => new NodeVaultFS(dir)],
] as [string, () => VaultFS][])('saves based on an outdated version on %s', (_name, makeFS) => {
  const names = async (fs: VaultFS) => (await fs.listDirectory('')).map((e) => e.name).sort();
  const bodyOf = async (fs: VaultFS, path: string) =>
    parseFrontmatter(await fs.readFile(path)).body;

  async function setup() {
    const fs = makeFS();
    await fs.writeFile('n.md', note('id-1', 'base'));
    return { fs, ctx: await makeCtx(fs) };
  }

  it('keep a version the editor has not seen as a conflict copy', async () => {
    const { fs, ctx } = await setup();
    await fs.writeFile('n.md', note('id-1', 'pulled'));

    const conflict = await writeNote(ctx, 'n.md', 'typed', 'base');
    expect(conflict).toMatchObject({ noteId: 'id-1', notePath: 'n.md' });
    expect(await fs.readFile(conflict!.conflictFilePath)).toBe(note('id-1', 'pulled'));
    expect(await bodyOf(fs, 'n.md')).toBe('typed');

    // The next save is based on the text just written.
    expect(await writeNote(ctx, 'n.md', 'typed more', 'typed')).toBeNull();
    expect(await names(fs)).toHaveLength(2);
  });

  it('overwrite silently when nothing would be lost', async () => {
    const { fs, ctx } = await setup();
    expect(await writeNote(ctx, 'n.md', 'one', 'base')).toBeNull();
    await updateFrontmatter(ctx, 'n.md', { tags: ['t'] }); // body unchanged
    expect(await writeNote(ctx, 'n.md', 'two', 'one')).toBeNull();
    expect(await writeNote(ctx, 'n.md', 'two', 'outdated')).toBeNull(); // same text already there
    expect(parseFrontmatter(await fs.readFile('n.md')).frontmatter.tags).toEqual(['t']);
    expect(await names(fs)).toEqual(['n.md']);
  });

  it('restore a file that was deleted meanwhile', async () => {
    const { fs, ctx } = await setup();
    await fs.deleteFile('n.md');
    expect(await writeNote(ctx, 'n.md', 'typed', 'base')).toBeNull();
    expect(await bodyOf(fs, 'n.md')).toBe('typed');
  });

  it('are not overwritten or deleted by a sync pass that looked at the file earlier', async () => {
    const { fs, ctx } = await setup();
    const seen = await fs.readFile('n.md');
    const save = writeNote(ctx, 'n.md', 'typed', 'base');
    await expect(writeSyncedNote(ctx, 'n.md', 'remote', seen)).rejects.toThrow(NoteChangedError);
    await expect(deleteSyncedFile(ctx, 'n.md', seen)).rejects.toThrow(NoteChangedError);
    await expect(writeSyncedNote(ctx, 'n.md', 'remote', null)).rejects.toThrow(NoteChangedError);
    await save;
    expect(await bodyOf(fs, 'n.md')).toBe('typed');
  });

  it('of a merge keep a version that arrived while merging', async () => {
    const { fs, ctx } = await setup();
    await fs.writeFile('c.sync-conflict-1.md', 'other');
    const read = await fs.readFile('n.md');
    await fs.writeFile('n.md', note('id-1', 'newer'));
    const res = await resolveConflict(
      ctx, 'n.md', 'c.sync-conflict-1.md', note('id-1', 'merged'), read,
    );
    expect(await bodyOf(fs, 'n.md')).toBe('merged');
    const copies = (await names(fs)).filter((n) => n !== 'n.md');
    expect(copies).toHaveLength(1);
    expect(await bodyOf(fs, copies[0]!)).toBe('newer');
    // Reported, so that the UI can tell the user about it.
    expect(res.conflict).toMatchObject({ notePath: 'n.md', conflictFilePath: copies[0] });
    expect(res.record.path).toBe('n.md');
  });

  it('of a merge are saved although the conflict copy has vanished', async () => {
    const { fs, ctx } = await setup();
    const read = await fs.readFile('n.md');
    const res = await resolveConflict(ctx, 'n.md', 'gone.md', note('id-1', 'merged'), read);
    expect(await bodyOf(fs, 'n.md')).toBe('merged');
    expect(res.conflict).toBeNull();
  });

  it('are kept as a conflict copy when the server version replaces them', async () => {
    const { fs, ctx } = await setup();
    const save = writeNote(ctx, 'n.md', 'typed', 'base');
    const { conflict } = await acceptServerVersion(ctx, 'n.md', note('id-1', 'remote'));
    await save;
    expect(await bodyOf(fs, 'n.md')).toBe('remote');
    expect(await bodyOf(fs, conflict.conflictFilePath)).toBe('typed');
  });
});

describe.each([
  ['MemoryVaultFS', () => new MemoryVaultFS()],
  ['NodeVaultFS', () => new NodeVaultFS(dir)],
] as [string, () => VaultFS][])('files with the same frontmatter id on %s', (_name, makeFS) => {
  const original = note('id-1', 'original');
  const copy = note('id-1', 'copy');

  it('are separate notes, and scanning rewrites neither', async () => {
    const fs = makeFS();
    await fs.writeFile('Note copy.md', copy);
    await fs.writeFile('Note.md', original);
    const { index } = await makeCtx(fs);
    expect(index.getAllNotes().map((n) => n.path).sort()).toEqual(['Note copy.md', 'Note.md']);
    expect(index.getNoteById('id-1')?.path).toBe('Note.md');
    expect(await fs.readFile('Note copy.md')).toBe(copy);
    expect(await fs.readFile('Note.md')).toBe(original);
  });

  it('stay separate when the copy appears later, is refreshed and is saved', async () => {
    const fs = makeFS();
    await fs.writeFile('Note.md', original);
    const ctx = await makeCtx(fs);
    await fs.writeFile('A.md', copy);
    const { id } = await ctx.index.addOrRefresh(fs, 'A.md');
    expect(id).not.toBe('id-1');
    expect((await ctx.index.addOrRefresh(fs, 'A.md')).id).toBe(id);
    expect((await ctx.index.addOrRefresh(fs, 'Note.md')).id).toBe('id-1');

    await writeNote(ctx, 'A.md', 'edited copy', 'copy');
    expect(parseFrontmatter(await fs.readFile('A.md')).frontmatter.id).toBe(id);
    expect(ctx.index.getNoteByPath('A.md')?.id).toBe(id);
    expect(await fs.readFile('Note.md')).toBe(original);
  });

  it('get their own id when the tags of the copy change, and keep it across a rename', async () => {
    const fs = makeFS();
    await fs.writeFile('Note.md', original);
    await fs.writeFile('Note copy.md', copy);
    const ctx = await makeCtx(fs);
    const { id } = ctx.index.getNoteByPath('Note copy.md')!;
    expect((await renameNote(ctx, 'Note copy.md', 'Other')).renamed.id).toBe(id);
    expect((await updateFrontmatter(ctx, 'Other.md', { tags: ['t'] })).id).toBe(id);
    expect(ctx.index.getNoteById('id-1')?.path).toBe('Note.md');
  });

  it('an external rename, even of the case only, is not taken for a copy', async () => {
    const fs = makeFS();
    await fs.writeFile('note.md', original);
    const { index } = await makeCtx(fs);
    await fs.renameFile('note.md', 'Note.md');
    expect((await index.addOrRefresh(fs, 'Note.md')).id).toBe('id-1');
  });
});

describe('case-only rename of a note with attachments', () => {
  it('moves the folder too, so that the next rename still finds it', async () => {
    const fs = new NodeVaultFS(dir);
    await fs.writeFile('trip.md', note('id-1', '![](trip/1.png)\n'));
    await fs.mkdir('trip');
    await fs.writeBinaryFile('trip/1.png', 'AAAA');
    const ctx = await makeCtx(fs);
    expect((await renameNote(ctx, 'trip.md', 'Trip')).renamed.bodyText).toBe('![](Trip/1.png)\n');
    const { renamed } = await renameNote(ctx, 'Trip.md', 'Journey');
    expect(renamed.bodyText).toBe('![](Journey/1.png)\n');
    expect(await fs.readBinaryFile('Journey/1.png')).toBe('AAAA');
  });
});
