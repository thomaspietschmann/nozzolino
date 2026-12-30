import { describe, it, expect } from 'vitest';
import { parseFrontmatter } from '@notes-app/common';
import { MemoryVaultFS } from './MemoryVaultFS.js';
import { buildVaultIndex } from './VaultIndex.js';
import {
  writeNote,
  createNote,
  renameNote,
  propagateRename,
  updateFrontmatter,
  deleteNote,
  saveImage,
  createConflictFromExternal,
  readImage,
  type VaultOpsContext,
} from './vaultOps.js';

const FIXED_ID = '00000000-0000-0000-0000-000000000001';
let idCounter = 0;
const makeId = () => `test-id-${++idCounter}`;

async function makeCtx(vaultFS: MemoryVaultFS): Promise<VaultOpsContext> {
  const index = await buildVaultIndex(vaultFS);
  return { vaultFS, index, generateId: makeId };
}

describe('writeNote', () => {
  it('creates the file with frontmatter on first write', async () => {
    const fs = new MemoryVaultFS();
    const ctx = await makeCtx(fs);
    await writeNote(ctx, 'note.md', '# Hello\n\nworld\n');
    const files = fs.getTextFiles();
    expect(files.has('note.md')).toBe(true);
    const { frontmatter, body } = parseFrontmatter(files.get('note.md')!);
    expect(frontmatter.id).toBeDefined();
    expect(typeof frontmatter.created).toBe('string');
    expect(typeof frontmatter.modified).toBe('string');
    expect(body).toBe('# Hello\n\nworld\n');
  });

  it('preserves existing id and created on subsequent writes', async () => {
    const existing = `---\nid: ${FIXED_ID}\ntags: []\ncreated: "2024-01-01T00:00:00.000Z"\nmodified: "2024-01-01T00:00:00.000Z"\n---\n# Old\n\n`;
    const fs = new MemoryVaultFS();
    fs.seed('note.md', existing);
    const ctx = await makeCtx(fs);
    await writeNote(ctx, 'note.md', '# New\n\nupdated\n');
    const { frontmatter } = parseFrontmatter(fs.getTextFiles().get('note.md')!);
    expect(frontmatter.id).toBe(FIXED_ID);
    expect(frontmatter.created).toBe('2024-01-01T00:00:00.000Z');
  });

  it('refreshes the index after write', async () => {
    const fs = new MemoryVaultFS();
    const ctx = await makeCtx(fs);
    await writeNote(ctx, 'note.md', '# Hello\n\nworld\n');
    const record = ctx.index.getNoteByTitle('note');
    expect(record).toBeDefined();
    expect(record?.path).toBe('note.md');
  });
});

describe('createNote', () => {
  it('creates a .md file with frontmatter and a blank body', async () => {
    const fs = new MemoryVaultFS();
    const ctx = await makeCtx(fs);
    const record = await createNote(ctx, 'My Note');
    expect(fs.getTextFiles().has('My Note.md')).toBe(true);
    const content = fs.getTextFiles().get('My Note.md')!;
    const { frontmatter, body } = parseFrontmatter(content);
    expect(frontmatter.id).toBeDefined();
    expect(frontmatter.tags).toEqual([]);
    expect(body).toBe('');
    expect(record.title).toBe('My Note');
  });

  it('sanitizes title characters in filename', async () => {
    const fs = new MemoryVaultFS();
    const ctx = await makeCtx(fs);
    await createNote(ctx, 'bad/chars:here');
    expect(fs.getTextFiles().has('bad-chars-here.md')).toBe(true);
  });
});

describe('renameNote + propagateRename', () => {
  it('renames the file and rewrites inbound wikilinks', async () => {
    // Filename stem must match the wikilink text exactly (case-insensitive)
    const oldContent = `---\nid: id-old\ntags: []\n---\n# Alpha\n\n`;
    const linkerContent = `---\nid: id-linker\ntags: []\n---\n# Linker\n\nSee [[Alpha]] for details.\n`;
    const fs = new MemoryVaultFS();
    fs.seed('Alpha.md', oldContent);
    fs.seed('linker.md', linkerContent);
    const ctx = await makeCtx(fs);

    const { renamed, propagated } = await renameNote(ctx, 'Alpha.md', 'Beta');
    expect(renamed.title).toBe('Beta');
    expect(renamed.path).toBe('Beta.md');
    expect(fs.getTextFiles().has('Beta.md')).toBe(true);
    expect(fs.getTextFiles().has('Alpha.md')).toBe(false);

    expect(propagated).toHaveLength(1);
    expect(propagated[0]?.path).toBe('linker.md');
    const updatedLinker = fs.getTextFiles().get('linker.md')!;
    expect(updatedLinker).toContain('[[Beta]]');
    expect(updatedLinker).not.toContain('[[Alpha]]');
  });

  it('follows links in another case, unless they mean another note', async () => {
    const fs = new MemoryVaultFS();
    fs.seed('Project X.md', '');
    fs.seed('Links.md', '[[project x]] [[ Project X ||hosts]]\n');
    const ctx = await makeCtx(fs);
    await renameNote(ctx, 'Project X.md', 'Project Y');
    expect(await fs.readFile('Links.md')).toBe('[[Project Y]] [[Project Y||hosts]]\n');

    fs.seed('sub/project y.md', '');
    fs.seed('More.md', '[[project y]] [[Project Y]]\n');
    const later = await makeCtx(fs);
    await renameNote(later, 'Project Y.md', 'Done');
    expect(await fs.readFile('More.md')).toBe('[[project y]] [[Done]]\n');
  });

  it.each(['.NET migration', ' ..NET migration '])('keeps %j visible after a restart', async (title) => {
    const fs = new MemoryVaultFS();
    fs.seed('A.md', '');
    const ctx = await makeCtx(fs);
    const created = await createNote(ctx, title);
    const { renamed } = await renameNote(ctx, 'A.md', '.hidden');
    expect([created.title, renamed.title]).toEqual(['NET migration', 'hidden']);
    const rescanned = await buildVaultIndex(fs);
    expect(rescanned.getAllNotes().map((n) => n.path).sort()).toEqual(['NET migration.md', 'hidden.md']);
  });

  it('does not accept a title without any usable character', async () => {
    const fs = new MemoryVaultFS();
    fs.seed('A.md', '');
    const ctx = await makeCtx(fs);
    expect((await createNote(ctx, '...')).title).toBe('Untitled');
    await expect(renameNote(ctx, 'A.md', '..')).rejects.toThrow('needs a name');
    expect(await fs.exists('A.md')).toBe(true);
  });

  it('propagateRename does nothing when no notes link to the old title', async () => {
    const fs = new MemoryVaultFS();
    fs.seed('note.md', `---\nid: id-1\ntags: []\n---\n# Note\n\nNo links here.\n`);
    const ctx = await makeCtx(fs);
    const propagated = await propagateRename(ctx, 'Ghost', 'Phantom');
    expect(propagated).toHaveLength(0);
  });
});

describe('updateFrontmatter', () => {
  it('patches tags without touching the body', async () => {
    const original = `---\nid: ${FIXED_ID}\ntags: []\n---\n# Title\n\nBody text.\n`;
    const fs = new MemoryVaultFS();
    fs.seed('note.md', original);
    const ctx = await makeCtx(fs);
    const record = await updateFrontmatter(ctx, 'note.md', { tags: ['a', 'b'] });
    expect(record.tags).toEqual(['a', 'b']);
    const { frontmatter, body } = parseFrontmatter(fs.getTextFiles().get('note.md')!);
    expect(frontmatter.tags).toEqual(['a', 'b']);
    expect(body).toBe('# Title\n\nBody text.\n');
  });

  it('patches emoji', async () => {
    const original = `---\nid: ${FIXED_ID}\ntags: []\n---\n# Title\n\n`;
    const fs = new MemoryVaultFS();
    fs.seed('note.md', original);
    const ctx = await makeCtx(fs);
    const record = await updateFrontmatter(ctx, 'note.md', { emoji: '🌟' });
    expect(record.emoji).toBe('🌟');
  });
});

describe('deleteNote', () => {
  it('removes the file and evicts from index', async () => {
    const fs = new MemoryVaultFS();
    fs.seed('note.md', `---\nid: id-del\ntags: []\n---\n# Del\n\n`);
    const ctx = await makeCtx(fs);
    expect(ctx.index.getNoteByTitle('note')).toBeDefined();
    await deleteNote(ctx, 'note.md');
    expect(fs.getTextFiles().has('note.md')).toBe(false);
    expect(ctx.index.getNoteByTitle('note')).toBeUndefined();
  });
});

describe('saveImage', () => {
  it('stores binary file in sibling folder and returns relative path', async () => {
    const fs = new MemoryVaultFS();
    const ctx = await makeCtx(fs);
    const relPath = await saveImage(ctx, 'abc123', 'png', 'note.md');
    expect(relPath.startsWith('note/')).toBe(true);
    expect(relPath.endsWith('.png')).toBe(true);
    const bins = fs.getBinaryFiles();
    expect(bins.has(relPath)).toBe(true);
    expect(bins.get(relPath)).toBe('abc123');
  });

  it('returns a link relative to the note and encoded for Markdown', async () => {
    const fs = new MemoryVaultFS();
    const ctx = await makeCtx(fs);
    const link = await saveImage(ctx, 'data', 'jpg', 'projects/My meeting.md');
    expect(link).toMatch(/^My%20meeting\/[^/]+\.jpg$/);
    const [stored] = [...fs.getBinaryFiles().keys()];
    expect(stored).toBe(`projects/${decodeURIComponent(link)}`);
    expect(await readImage(ctx, 'projects/My meeting.md', link)).toEqual({
      base64: 'data',
      mime: 'image/jpeg',
    });
  });
});

describe('readImage', () => {
  it('falls back to the vault-relative links of earlier versions', async () => {
    const fs = new MemoryVaultFS();
    await fs.writeBinaryFile('sub/Note/1.png', 'data');
    const ctx = await makeCtx(fs);
    expect(await readImage(ctx, 'sub/Note.md', 'sub/Note/1.png')).toEqual({
      base64: 'data',
      mime: 'image/png',
    });
  });

  it('reads nothing but images, and nothing outside the vault', async () => {
    const fs = new MemoryVaultFS();
    const read: string[] = [];
    fs.readBinaryFile = async (path) => {
      read.push(path);
      return 'data';
    };
    const ctx = await makeCtx(fs);
    for (const src of ['../x.png', '%2e%2e/x.png', '/etc/x.png', 'file:///x.png', 'secret.txt']) {
      expect(await readImage(ctx, 'Note.md', src)).toBeNull();
    }
    expect(read).toEqual([]);
  });
});

describe('renameNote with attachments', () => {
  const note = (id: string, body: string) => `---\nid: ${id}\ntags: []\n---\n${body}`;

  it('moves the attachment folder and rewrites links into it', async () => {
    const fs = new MemoryVaultFS();
    fs.seed('sub/Old name.md', note('a', '![](Old%20name/1.png) ![](<Old name/2.png>) [x](other.pdf)\n'));
    fs.seed('Index.md', note('b', '![](sub/Old%20name/1.png)\n'));
    await fs.writeBinaryFile('sub/Old name/1.png', 'one');
    await fs.writeBinaryFile('sub/Old name/2.png', 'two');
    const ctx = await makeCtx(fs);

    const { renamed, propagated } = await renameNote(ctx, 'sub/Old name.md', 'New (1)');

    expect([...fs.getBinaryFiles().keys()].sort()).toEqual(['sub/New (1)/1.png', 'sub/New (1)/2.png']);
    expect(renamed.bodyText).toBe('![](New%20%281%29/1.png) ![](New%20%281%29/2.png) [x](other.pdf)\n');
    expect(propagated.map((n) => n.bodyText)).toEqual(['![](sub/New%20%281%29/1.png)\n']);
  });

  it('rewrites the vault-relative links of earlier versions', async () => {
    const fs = new MemoryVaultFS();
    fs.seed('sub/Old.md', note('a', '![](sub/Old/1.png)\n'));
    fs.seed('My Note.md', note('b', '![](My Note/2.png) and [x](My Note/a b)\n'));
    await fs.writeBinaryFile('sub/Old/1.png', 'one');
    await fs.writeBinaryFile('My Note/2.png', 'two');
    const ctx = await makeCtx(fs);

    expect((await renameNote(ctx, 'sub/Old.md', 'New')).renamed.bodyText).toBe('![](New/1.png)\n');
    expect((await renameNote(ctx, 'My Note.md', 'Your Note')).renamed.bodyText).toBe(
      '![](Your%20Note/2.png) and [x](My Note/a b)\n',
    );
  });

  it.each(['Note', 'My Note'])('keeps the links of a same-named note elsewhere (%s)', async (title) => {
    const fs = new MemoryVaultFS();
    const own = `![](${title}/own.png)\n`;
    fs.seed(`${title}.md`, `![](${encodeURI(title)}/root.png)\n`);
    fs.seed(`sub/${title}.md`, own);
    fs.seed('sub/Legacy.md', `![](${title}/root.png)\n`);
    await fs.writeBinaryFile(`${title}/root.png`, 'AA==');
    await fs.writeBinaryFile(`sub/${title}/own.png`, 'AA==');
    const ctx = await makeCtx(fs);
    await renameNote(ctx, `${title}.md`, 'Renamed');
    expect(await fs.readFile('Renamed.md')).toContain('(Renamed/root.png)');
    expect(await fs.readFile(`sub/${title}.md`)).toBe(own);
    expect(await fs.readFile('sub/Legacy.md')).toBe('![](../Renamed/root.png)\n');
  });

  it('leaves the folder alone when it contains notes or the new name is taken', async () => {
    const fs = new MemoryVaultFS();
    fs.seed('A.md', note('a', '![](A/1.png)\n'));
    fs.seed('A/Child.md', note('c', 'x\n'));
    fs.seed('B.md', note('b', '![](B/1.png)\n'));
    await fs.writeBinaryFile('A/1.png', 'one');
    await fs.writeBinaryFile('B/1.png', 'two');
    await fs.writeBinaryFile('C/1.png', 'three');
    const ctx = await makeCtx(fs);

    expect((await renameNote(ctx, 'A.md', 'D')).renamed.bodyText).toBe('![](A/1.png)\n');
    expect((await renameNote(ctx, 'B.md', 'C')).renamed.bodyText).toBe('![](B/1.png)\n');
    expect(fs.getBinaryFiles().get('C/1.png')).toBe('three');
  });
});

describe('createConflictFromExternal', () => {
  it('keeps both copies when two conflicts happen within the same second', async () => {
    const fs = new MemoryVaultFS();
    fs.seed('sub/note.md', 'first version');
    const ctx = await makeCtx(fs);
    const ts = '2024-01-01T12:00:00.000Z';
    const a = await createConflictFromExternal(ctx, 'sub/note.md', ts);
    await fs.writeFile('sub/note.md', 'second version');
    const b = await createConflictFromExternal(ctx, 'sub/note.md', ts);
    expect(a.conflictFilePath).toBe('sub/note.sync-conflict-20240101-120000-LOCAL.md');
    expect(await fs.readFile(a.conflictFilePath)).toBe('first version');
    expect(await fs.readFile(b.conflictFilePath)).toBe('second version');
  });
});
