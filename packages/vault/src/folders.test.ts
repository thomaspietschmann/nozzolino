/** Folders: creating them, creating notes in them and moving notes between them. */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { promises as fs } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { parseFrontmatter } from '@notes-app/common';
import { NodeVaultFS } from './NodeVaultFS.js';
import { buildVaultIndex } from './VaultIndex.js';
import { inspectFolder, listEmptyFolders } from './VaultScanner.js';
import { createFolder, createNote, moveNote, renameNote } from './vaultOps.js';
import type { VaultOpsContext } from './vaultOps.js';

let root: string;
let vaultFS: NodeVaultFS;

beforeEach(async () => {
  root = await fs.mkdtemp(join(tmpdir(), 'folders-'));
  vaultFS = new NodeVaultFS(root);
});
afterEach(() => fs.rm(root, { recursive: true, force: true }));

const note = (id: string, body: string) => `---\nid: ${id}\ntags: []\n---\n${body}`;
async function open(files: Record<string, string>): Promise<VaultOpsContext> {
  for (const [path, content] of Object.entries(files)) await vaultFS.writeFile(path, content);
  let n = 0;
  return { vaultFS, index: await buildVaultIndex(vaultFS), generateId: () => `new-${++n}` };
}
const body = async (path: string) => parseFrontmatter(await vaultFS.readFile(path)).body;

describe('createFolder', () => {
  it('creates nested folders, which are listed while they are empty', async () => {
    const ctx = await open({ 'Note/img.png': 'x', 'Note.md': note('n', '') });
    expect(await createFolder(ctx, '', 'Projects ')).toBe('Projects');
    expect(await createFolder(ctx, 'Projects', 'a/b.')).toBe('Projects/a-b');
    expect(await listEmptyFolders(vaultFS)).toEqual(['Projects', 'Projects/a-b']);
    await createNote(ctx, 'Plan', 'Projects/a-b');
    expect(await listEmptyFolders(vaultFS)).toEqual([]);
  });

  it('returns an existing folder and refuses names that would be hidden or are files', async () => {
    const ctx = await open({ 'work/A.md': note('a', ''), LICENSE: 'x' });
    expect(await createFolder(ctx, '', 'Work')).toBe('work');
    await expect(createFolder(ctx, '', 'license')).rejects.toThrow('already exists');
    for (const name of ['.hidden', '..', ' ', 'node_modules']) {
      await expect(createFolder(ctx, '', name)).rejects.toThrow();
    }
    expect((await fs.readdir(root)).sort()).toEqual(['LICENSE', 'work']);
  });
});

describe('createNote in a folder', () => {
  it('writes an empty note there', async () => {
    const ctx = await open({});
    const record = await createNote(ctx, 'foo', 'projects');
    expect(record.path).toBe('projects/foo.md');
    expect(await body('projects/foo.md')).toBe('');
  });

  it('picks a title that is free in the whole vault, as links contain only the title', async () => {
    const ctx = await open({ 'Ideas.md': note('i', 'keep') });
    expect((await createNote(ctx, 'Ideas', 'projects')).path).toBe('projects/Ideas 2.md');
    expect(await body('Ideas.md')).toBe('keep');
  });

  it('refuses hidden folders and paths out of the vault', async () => {
    const ctx = await open({});
    await expect(createNote(ctx, 'x', '../other')).rejects.toThrow();
    await expect(createNote(ctx, 'x', '.trash')).rejects.toThrow();
  });
});

describe('renameNote', () => {
  it('takes conflict copies along, which would otherwise belong to no note', async () => {
    const tag = '.sync-conflict-20240101-120000-AAAAAAA.md';
    const ctx = await open({
      'work/Old.md': note('o', 'mine'),
      [`work/Old${tag}`]: note('o', 'theirs'),
      [`work/Older${tag}`]: note('x', 'of another note'),
    });
    const { conflictsMoved } = await renameNote(ctx, 'work/Old.md', 'New');
    expect(conflictsMoved).toEqual([{ from: `work/Old${tag}`, to: `work/New${tag}` }]);
    expect((await fs.readdir(join(root, 'work'))).sort()).toEqual(
      ['New.md', `New${tag}`, `Older${tag}`].sort(),
    );
    expect(await body(`work/New${tag}`)).toBe('theirs');
  });
});

describe('moveNote', () => {
  it('takes attachments and conflict copies along and keeps the id', async () => {
    const conflict = 'My Note.sync-conflict-20240101-120000-AAAAAAA.md';
    const ctx = await open({
      'My Note.md': note('m', '![](My%20Note/a.png)\n'),
      'My Note/a.png': 'png',
      [conflict]: note('m', 'theirs'),
    });
    const result = await moveNote(ctx, 'My Note.md', 'work/2024');
    expect(result).toMatchObject({
      renamed: { id: 'm', path: 'work/2024/My Note.md' },
      attachmentsMoved: true,
      conflictsMoved: [{ from: conflict, to: `work/2024/${conflict}` }],
    });
    expect(await body('work/2024/My Note.md')).toBe('![](My%20Note/a.png)\n');
    expect(await vaultFS.readFile('work/2024/My Note/a.png')).toBe('png');
    expect(await body(`work/2024/${conflict}`)).toBe('theirs');
    expect(await fs.readdir(root)).toEqual(['work']);
    expect(ctx.index.getNoteByPath('My Note.md')).toBeUndefined();
  });

  it('rebases the links of the note', async () => {
    const ctx = await open({
      'a/Note.md': note(
        'n',
        '[pdf](docs/x%20y.pdf#page=2) [up](../Root.md) ![](a/Note/old.png) [web](https://e.org/a) [out](../../z.txt) [dead](gone.md) [abs](/etc/hosts)\n' +
          '![](shared/s.png)\n\n[ref]: docs/x%20y.pdf\n\n`[c](docs/x.pdf)`\n\n```\n[c](docs/x.pdf)\n```\n',
      ),
      'a/docs/x y.pdf': '',
      'a/Note/old.png': '',
      'shared/s.png': '',
      'Root.md': note('r', ''),
    });
    await moveNote(ctx, 'a/Note.md', 'b/c');
    expect(await body('b/c/Note.md')).toBe(
      '[pdf](../../a/docs/x%20y.pdf#page=2) [up](../../Root.md) ![](Note/old.png) [web](https://e.org/a) [out](../../../z.txt) [dead](../../a/gone.md) [abs](/etc/hosts)\n' +
        '![](../../shared/s.png)\n\n[ref]: ../../a/docs/x%20y.pdf\n\n`[c](docs/x.pdf)`\n\n```\n[c](docs/x.pdf)\n```\n',
    );
  });

  it('updates links from other notes and leaves everything else in them alone', async () => {
    const other = '[n](../a/Note.md) ![](../a/Note/i.png) [x](Note/i.png) [[Note]]\n';
    const ctx = await open({
      'a/Note.md': note('n', ''),
      'a/Note/i.png': '',
      'b/Other.md': note('o', other),
      'b/Note/i.png': '',
    });
    const { propagated } = await moveNote(ctx, 'a/Note.md', '');
    expect(propagated.map((n) => n.path)).toEqual(['b/Other.md']);
    expect(await body('b/Other.md')).toBe(
      '[n](../Note.md) ![](../Note/i.png) [x](Note/i.png) [[Note]]\n',
    );
  });

  it('updates the vault-relative links of earlier versions in other notes', async () => {
    const ctx = await open({
      'Note.md': note('n', ''),
      'Note/a.png': 'x',
      'sub/Other.md': note('o', '![](Note/a.png)\n'),
    });
    await moveNote(ctx, 'Note.md', 'target');
    expect(await body('sub/Other.md')).toBe('![](../target/Note/a.png)\n');
  });

  it('never overwrites a note, whatever the case of its name', async () => {
    const ctx = await open({ 'Note.md': note('n', 'mine'), 'work/note.md': note('w', 'other') });
    await expect(moveNote(ctx, 'Note.md', 'work')).rejects.toThrow('already exists');
    expect(await body('Note.md')).toBe('mine');
    expect(await body('work/note.md')).toBe('other');
  });

  it('leaves attachments where they are if their folder is taken or is the target', async () => {
    const ctx = await open({
      'Note.md': note('n', '![](Note/i.png)'),
      'Note/i.png': 'mine',
      'work/Note/i.png': 'other',
    });
    expect((await moveNote(ctx, 'Note.md', 'work')).attachmentsMoved).toBe(false);
    expect(await body('work/Note.md')).toBe('![](../Note/i.png)');
    expect(await vaultFS.readFile('work/Note/i.png')).toBe('other');
    await moveNote(ctx, 'work/Note.md', '');
    expect(await body('Note.md')).toBe('![](Note/i.png)');
    await moveNote(ctx, 'Note.md', 'Note');
    expect(await body('Note/Note.md')).toBe('![](i.png)');
  });
});

describe('NodeVaultFS.moveFile', () => {
  it('refuses an existing target', async () => {
    await open({ 'a.txt': 'a', 'b/a.txt': 'b' });
    await expect(vaultFS.moveFile('a.txt', 'b/a.txt')).rejects.toThrow('EEXIST');
    expect(await vaultFS.readFile('b/a.txt')).toBe('b');
    expect(await vaultFS.readFile('a.txt')).toBe('a');
  });
});

describe('inspectFolder', () => {
  it('counts notes without reading them', async () => {
    await open({
      'A.md': '',
      'sub/B.md': '',
      'A.sync-conflict-20240101-120000-AAAAAAA.md': '',
      '.trash/C.md': '',
      'x.pdf': '',
    });
    vaultFS.readFile = () => Promise.reject(new Error('must not read'));
    expect(await inspectFolder(vaultFS)).toEqual({ noteCount: 2, isEmpty: false, complete: true });
  });

  it('ignores hidden files, stops at the time limit and reports a missing folder', async () => {
    await open({ '.DS_Store': '' });
    expect(await inspectFolder(vaultFS)).toMatchObject({ noteCount: 0, isEmpty: true });
    expect(await inspectFolder(vaultFS, 0)).toMatchObject({ complete: false });
    await expect(inspectFolder(new NodeVaultFS(join(root, 'gone')))).rejects.toThrow();
  });
});
