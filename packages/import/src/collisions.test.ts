/** Importing into a non-empty vault, and awkward attachment refs and titles. */
import { describe, it, expect } from 'vitest';
import { MemoryVaultFS, buildVaultIndex } from '@notes-app/vault';
import type { VaultOpsContext } from '@notes-app/vault';
import { parseFrontmatter, parseWikiLinks } from '@notes-app/common';
import { MemoryImportSource } from './ImportSource.js';
import { prepareImport } from './prepareImport.js';
import { writeImport } from './writeImport.js';

async function makeCtx(vaultFS: MemoryVaultFS): Promise<VaultOpsContext> {
  return { vaultFS, index: await buildVaultIndex(vaultFS), generateId: () => 'id' };
}

const body = (content: string) => parseFrontmatter(content).body;

describe('import into a vault with existing files', () => {
  const source = new MemoryImportSource({
    'todo.md': '# Todo\n\n![a](files/a.png)\n',
    'index-note.md': '# Index\n\nSee [Todo](todo.md).\n',
    'files/a.png': 'new image',
  });

  async function seededVault(): Promise<MemoryVaultFS> {
    const vaultFS = new MemoryVaultFS();
    vaultFS.seed('todo.md', 'mine');
    vaultFS.seed('sub/Index.md', 'mine too');
    await vaultFS.writeBinaryFile('files/a.png', Buffer.from('old image').toString('base64'));
    return vaultFS;
  }

  it('renames around them, keeps the originals and reports it', async () => {
    const vaultFS = await seededVault();
    const { notes, attachments, summary } = await prepareImport(source, { vaultFS });
    await writeImport(await makeCtx(vaultFS), notes, attachments);

    expect(await vaultFS.readFile('todo.md')).toBe('mine');
    expect(await vaultFS.readBinaryFile('files/a.png')).toBe(
      Buffer.from('old image').toString('base64')
    );
    expect(summary.renamed).toEqual(
      expect.arrayContaining([
        { from: 'Todo.md', to: 'Todo 2.md' },
        { from: 'Index.md', to: 'Index 2.md' },
        { from: 'files/a.png', to: 'files/a 2.png' },
      ])
    );
    expect(body(await vaultFS.readFile('Todo 2.md'))).toContain('![a](files/a%202.png)');
    expect(parseWikiLinks(await vaultFS.readFile('Index 2.md'))[0]?.targetTitle).toBe('Todo 2');
    expect(await vaultFS.exists('files/a 2.png')).toBe(true);
  });

  it('treats names as equal that the file system does (ß and ss, case, Unicode form)', async () => {
    const vaultFS = new MemoryVaultFS();
    vaultFS.seed('Strasse.md', 'mine');
    await vaultFS.writeBinaryFile('files/Maße.png', 'b2xk');
    const { summary } = await prepareImport(
      new MemoryImportSource({ 'a.md': '# Straße\n\n![](files/MASSE.png)\n', 'files/MASSE.png': 'x' }),
      { vaultFS }
    );
    expect(summary.renamed).toEqual([
      { from: 'Straße.md', to: 'Straße 2.md' },
      { from: 'files/MASSE.png', to: 'files/MASSE 2.png' },
    ]);
  });

  it('skips an identical attachment and reports it', async () => {
    const vaultFS = new MemoryVaultFS();
    await vaultFS.writeBinaryFile('files/a.png', Buffer.from('new image').toString('base64'));
    const { attachments, summary } = await prepareImport(source, { vaultFS });

    expect(attachments).toEqual([]);
    expect(summary.skipped).toEqual(['files/a.png']);
  });

  it('writeImport never overwrites, even without a prepared vault listing', async () => {
    const vaultFS = new MemoryVaultFS();
    vaultFS.seed('Todo.md', 'mine');
    await vaultFS.writeBinaryFile('files/a.png', 'b2xk');
    const { notes, attachments } = await prepareImport(source);
    const { skipped } = await writeImport(await makeCtx(vaultFS), notes, attachments);

    expect(await vaultFS.readFile('Todo.md')).toBe('mine');
    expect(await vaultFS.readBinaryFile('files/a.png')).toBe('b2xk');
    expect(skipped).toEqual(['Todo.md', 'files/a.png']);
  });
});

describe('attachment refs and titles', () => {
  it('decodes encoded names, ignores URLs and counts each file once', async () => {
    const { notes, attachments, summary } = await prepareImport(
      new MemoryImportSource({
        'n.md':
          '# N\n\n![pic](files/my%20pic.png) [doc](files/r.pdf) [site](https://example.com)\n' +
          '[odd](https://e.com/100%) [gone](files/gone.pdf)\n',
        'files/my pic.png': 'png',
        'files/r.pdf': 'pdf',
      })
    );

    expect(attachments.map((a) => a.vaultPath).sort()).toEqual(['files/my pic.png', 'files/r.pdf']);
    expect(summary.attachmentCount).toBe(2);
    expect(summary.missingAttachments).toEqual(['files/gone.pdf']);
    expect(body(notes[0]!.content)).toContain('![pic](files/my%20pic.png)');
  });

  it('finds files next to a nested note and keeps equal names apart', async () => {
    const { notes, attachments } = await prepareImport(
      new MemoryImportSource({
        'one/a.md': '# A\n\n![x](files/x.png)\n',
        'two/b.md': '# B\n\n![x](files/x.png)\n',
        'one/files/x.png': '1',
        'two/files/x.png': '2',
      })
    );

    expect(attachments.map((a) => a.vaultPath)).toEqual(['files/x.png', 'files/x 2.png']);
    expect(body(notes[1]!.content)).toContain('![x](files/x%202.png)');
  });

  it('never stores a file outside the vault', async () => {
    const { attachments } = await prepareImport(
      new MemoryImportSource({ 'n.md': '# N\n\n[x](../secret.txt)\n', '../secret.txt': 's' })
    );
    expect(attachments.every((a) => !a.vaultPath.startsWith('..'))).toBe(true);
  });

  it('links to the sanitized filename of a title with special characters', async () => {
    const { notes } = await prepareImport(
      new MemoryImportSource({
        'plan.md': '# Ideas/2024: plan\n',
        'n.md': '# N\n\n[plan](plan.md)\n',
      })
    );

    expect(notes.map((n) => n.relativePath)).toContain('Ideas-2024- plan.md');
    const n = notes.find((note) => note.relativePath === 'N.md')!;
    expect(body(n.content)).toContain('[[Ideas-2024- plan]]');
  });
});
