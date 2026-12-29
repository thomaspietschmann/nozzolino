import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtemp, rm } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { parseFrontmatter } from '@notes-app/common';
import type { VaultFS } from './VaultFS.js';
import { MemoryVaultFS } from './MemoryVaultFS.js';
import { NodeVaultFS } from './NodeVaultFS.js';
import { buildVaultIndex } from './VaultIndex.js';
import {
  createNote,
  renameNote,
  updateFrontmatter,
  writeNote,
  NoteExistsError,
  type VaultOpsContext,
} from './vaultOps.js';

let ids = 0;
async function makeCtx(vaultFS: VaultFS): Promise<VaultOpsContext> {
  return { vaultFS, index: await buildVaultIndex(vaultFS), generateId: () => `gen-${++ids}` };
}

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
    expect(second.bodyText).toContain('# Untitled 2');
    expect(third.path).toBe('untitled 3.md');
    expect(await fs.readFile('Untitled.md')).toContain('precious');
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
