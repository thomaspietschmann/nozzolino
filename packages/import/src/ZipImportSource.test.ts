import { describe, it, expect, beforeAll, vi } from 'vitest';
import JSZip from 'jszip';
import { MemoryImportSource } from './ImportSource.js';
import { ZipImportSource } from './ZipImportSource.js';
import { prepareImport } from './prepareImport.js';

const FILE_MAP: Record<string, string> = {
  'note-a.md': '# Note A\n\nContent of A.',
  'note-b.md': '# Note B\n\nContent of B.',
  'subdir/note-c.md': '# Note C\n\nContent of C.',
};

async function buildZipBuffer(): Promise<Uint8Array> {
  const zip = new JSZip();
  for (const [path, content] of Object.entries(FILE_MAP)) {
    zip.file(path, content);
  }
  return zip.generateAsync({ type: 'uint8array' });
}

describe('ZipImportSource', () => {
  let zipSource: ZipImportSource;
  let memSource: MemoryImportSource;

  beforeAll(async () => {
    const buf = await buildZipBuffer();
    zipSource = await ZipImportSource.fromBuffer(buf);
    memSource = new MemoryImportSource(FILE_MAP);
  });

  it('list() returns the same paths as MemoryImportSource', () => {
    const zipPaths = [...zipSource.list()].sort();
    const memPaths = [...memSource.list()].sort();
    expect(zipPaths).toEqual(memPaths);
  });

  it('readText() returns the same content as MemoryImportSource', async () => {
    for (const path of Object.keys(FILE_MAP)) {
      const zipContent = await zipSource.readText(path);
      const memContent = await memSource.readText(path);
      expect(zipContent).toBe(memContent);
    }
  });

  it('readBinary() decodes to matching UTF-8 string', async () => {
    const path = 'note-a.md';
    const bytes = await zipSource.readBinary(path);
    const decoded = new TextDecoder().decode(bytes);
    expect(decoded).toBe(FILE_MAP[path]);
  });

  it('throws for missing entry', async () => {
    await expect(zipSource.readText('does-not-exist.md')).rejects.toThrow();
  });

  it('list() does not include directory entries', () => {
    const paths = zipSource.list();
    expect(paths.every((p) => !p.endsWith('/'))).toBe(true);
  });
});

describe('ZipImportSource with a hostile archive', () => {
  const MB = 1024 * 1024;
  const pack = async (files: Record<string, string | Uint8Array>) => {
    const zip = new JSZip();
    for (const [path, content] of Object.entries(files)) zip.file(path, content);
    return zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
  };

  it('refuses too many files and too much text or data', async () => {
    const data = await pack({ 'a.md': 'x'.repeat(2 * MB), 'b.bin': new Uint8Array(2 * MB) });
    const open = (limits: object) => ZipImportSource.fromBuffer(data, limits);
    await expect(open({ entries: 1 })).rejects.toThrow('more than 1 files');
    await expect(open({ totalBytes: 3 * MB })).rejects.toThrow('larger than 3 MB');
    await expect(open({ noteBytes: MB })).rejects.toThrow('notes of the archive');
    await expect(open({ totalBytes: 4 * MB, noteBytes: 2 * MB })).resolves.toBeDefined();
  });

  it('leaves out an attachment that is too large and names it', async () => {
    const data = await pack({ 'a.md': '![](big.bin) ![](small.bin)', 'big.bin': new Uint8Array(2 * MB), 'small.bin': 'x' });
    const source = await ZipImportSource.fromBuffer(data, { fileBytes: MB });
    const { attachments, summary } = await prepareImport(source);
    expect(attachments.map((a) => a.vaultPath)).toEqual(['small.bin']);
    expect(summary.missingAttachments).toEqual(['big.bin (too large)']);
    await expect(source.readBinary('big.bin')).rejects.toThrow('larger than 1 MB');
  });

  it('stops unpacking a file that is larger than the archive states', async () => {
    const data = await pack({ 'a.bin': new Uint8Array(5 * MB) });
    // The uncompressed size in the central directory, which is what the reader goes by.
    const directory = Buffer.from(data).lastIndexOf(Buffer.from('PK\x01\x02', 'latin1'));
    new DataView(data.buffer, data.byteOffset).setUint32(directory + 24, 10, true);
    const source = await ZipImportSource.fromBuffer(data);
    await expect(source.readBinary('a.bin')).rejects.toThrow('larger than stated');
  });

  it('does not unpack attachments for the preview', async () => {
    const data = await pack({ 'a.md': '![](pic.png)', 'pic.png': 'x' });
    const source = await ZipImportSource.fromBuffer(data);
    const read = vi.spyOn(source, 'readBinary');
    const { attachments } = await prepareImport(source);
    expect(read.mock.calls.flat()).toEqual(['a.md']);
    expect(await attachments[0]!.readBase64()).toBe('eA==');
  });

  it('creates no hidden files', async () => {
    const data = await pack({ 'a.md': '[s](.hidden/run.sh) [i](.stignore)', '.hidden/run.sh': 'x', '.stignore': '*' });
    const { attachments, notes } = await prepareImport(await ZipImportSource.fromBuffer(data));
    expect(attachments.map((a) => a.vaultPath)).toEqual(['hidden/run.sh', 'stignore']);
    expect(notes[0]!.content).toContain('[s](hidden/run.sh) [i](stignore)');
  });
});
