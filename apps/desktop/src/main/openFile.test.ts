import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const send = vi.hoisted(() => vi.fn());
vi.mock('./mainWindow.js', () => ({ sendToRenderer: send }));

import { fileArgument, requestOpenFile, resolveOpenFile, takeOpenFileRequest } from './openFile.js';

let root: string;
const at = (...parts: string[]) => join(root, ...parts);

async function put(path: string, content = 'x') {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, content);
}

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'notes-openfile-')));
  await put(at('vault', 'A.md'));
  await put(at('vault', 'inner', 'B.md'));
  await put(at('other', 'C.md'));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe('fileArgument', () => {
  it('finds paths and file URLs, relative to the given folder', () => {
    expect(fileArgument(['notes', '--no-sandbox', 'My note.md'], '/home/me')).toBe('/home/me/My note.md');
    expect(fileArgument(['electron', '/app/index.js', '/a/b.MD'], '/')).toBe('/a/b.MD');
    expect(fileArgument(['notes', pathToFileURL('/a/ü b.md').href], '/')).toBe('/a/ü b.md');
    expect(fileArgument(['notes', 'x.markdown'], '/h')).toBe('/h/x.markdown');
  });

  it('ignores a command line without a Markdown file', () => {
    expect(fileArgument(['/opt/Nozzolino/notes.md'], '/')).toBeNull();
    expect(fileArgument(['notes', '.', '--file=x.md', 'a.txt'], '/')).toBeNull();
  });
});

describe('resolveOpenFile', () => {
  const note = (vaultPath: string, relativePath: string, needsConfirm = false) => ({
    kind: 'note',
    vaultPath,
    relativePath,
    needsConfirm,
  });

  it('prefers the open vault, then the innermost known one', async () => {
    const file = at('vault', 'inner', 'B.md');
    expect(await resolveOpenFile(file, at('vault'), [at('vault', 'inner')])).toEqual(
      note(at('vault'), 'inner/B.md'),
    );
    expect(await resolveOpenFile(file, at('other'), [at('vault'), at('vault', 'inner')])).toEqual(
      note(at('vault', 'inner'), 'B.md'),
    );
  });

  it('asks before a folder that is not a known vault is opened', async () => {
    expect(await resolveOpenFile(at('other', 'C.md'), at('vault'), [at('vault')])).toEqual(
      note(at('other'), 'C.md', true),
    );
  });

  it('recognises a vault reached through a symbolic link', async () => {
    await symlink(at('vault'), at('link'));
    expect(await resolveOpenFile(at('link', 'A.md'), at('vault'), [])).toEqual(note(at('vault'), 'A.md'));
  });

  it('rejects what a vault scan would not find', async () => {
    await put(at('vault', '.trash', 'T.md'));
    await put(at('vault', 'node_modules', 'N.md'));
    await put(at('other', 'U.MD'));
    await put(at('other', 'x.markdown'));
    for (const file of [
      at('vault', '.trash', 'T.md'),
      at('vault', 'node_modules', 'N.md'),
      at('other', 'U.MD'),
      at('other', 'x.markdown'),
      at('other', 'missing.md'),
    ]) {
      expect((await resolveOpenFile(file, at('vault'), [])).kind, file).toBe('rejected');
    }
  });

  it('opens the note of a conflict copy', async () => {
    await put(at('vault', 'A.sync-conflict-20250101-120000-ABCDEFG.md'));
    expect(
      await resolveOpenFile(at('vault', 'A.sync-conflict-20250101-120000-ABCDEFG.md'), at('vault'), []),
    ).toEqual(note(at('vault'), 'A.md'));
  });
});

describe('open requests', () => {
  it('tells the renderer and hands each file out once', async () => {
    requestOpenFile(at('vault', 'A.md'));
    expect(send).toHaveBeenCalledWith('app:openFileRequested');
    expect(await takeOpenFileRequest(at('vault'), [])).toMatchObject({ relativePath: 'A.md' });
    expect(await takeOpenFileRequest(at('vault'), [])).toBeNull();
  });
});
