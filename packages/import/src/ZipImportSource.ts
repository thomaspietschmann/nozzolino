import JSZip from 'jszip';
import type { JSZipObject } from 'jszip';
import type { ImportSource } from './ImportSource.js';

const MB = 1024 * 1024;

/**
 * Limits for unpacked sizes. A few hundred kilobytes of zip can hold gigabytes, which would
 * end the app or fill the disk.
 */
export interface ZipLimits {
  entries: number;
  /** All files together. */
  totalBytes: number;
  /** All notes together; they are in memory at the same time. */
  noteBytes: number;
  /** One file; as base64 it has to fit into a string. */
  fileBytes: number;
}

export const ZIP_LIMITS: ZipLimits = {
  entries: 100_000,
  totalBytes: 10_000 * MB,
  noteBytes: 200 * MB,
  fileBytes: 250 * MB,
};

/** The size that the archive states for a file. It is checked while unpacking. */
function statedSize(entry: JSZipObject): number {
  const { _data } = entry as unknown as { _data?: { uncompressedSize?: number } };
  return _data?.uncompressedSize ?? 0;
}

/**
 * ImportSource backed by a JSZip archive.
 * Use `ZipImportSource.fromBuffer(data)` to construct an instance.
 */
export class ZipImportSource implements ImportSource {
  private readonly filePaths: string[];

  private constructor(
    private readonly zip: JSZip,
    private readonly limits: ZipLimits,
  ) {
    const files = Object.values(zip.files).filter((f) => !f.dir);
    this.filePaths = files.map((f) => f.name);

    const total = (entries: JSZipObject[]) => entries.reduce((sum, f) => sum + statedSize(f), 0);
    if (files.length > limits.entries) {
      throw new Error(`The archive has more than ${limits.entries} files.`);
    }
    if (total(files) > limits.totalBytes) {
      throw new Error(`The archive is larger than ${limits.totalBytes / MB} MB when unpacked.`);
    }
    if (total(files.filter((f) => f.name.endsWith('.md'))) > limits.noteBytes) {
      throw new Error(`The notes of the archive are larger than ${limits.noteBytes / MB} MB.`);
    }
  }

  /**
   * Loads a zip archive from a Uint8Array and returns a ready-to-use source.
   * Throws if it is beyond the limits.
   */
  static async fromBuffer(
    data: Uint8Array,
    limits: Partial<ZipLimits> = {},
  ): Promise<ZipImportSource> {
    const zip = await JSZip.loadAsync(data);
    return new ZipImportSource(zip, { ...ZIP_LIMITS, ...limits });
  }

  list(): string[] {
    return this.filePaths;
  }

  isTooLarge(path: string): boolean {
    return statedSize(this.entry(path)) > this.limits.fileBytes;
  }

  async readText(path: string): Promise<string> {
    return new TextDecoder().decode(await this.readBinary(path));
  }

  async readBinary(path: string): Promise<Uint8Array> {
    const entry = this.entry(path);
    if (this.isTooLarge(path)) {
      throw new Error(`${path} is larger than ${this.limits.fileBytes / MB} MB.`);
    }
    return unpack(entry, statedSize(entry));
  }

  private entry(path: string): JSZipObject {
    const entry = this.zip.file(path);
    if (!entry) throw new Error(`ZipImportSource: entry not found: ${path}`);
    return entry;
  }
}

/** Documented by JSZip, but missing in its types. */
interface ByteStream {
  on(event: 'data', callback: (chunk: Uint8Array) => void): this;
  on(event: 'error', callback: (error: Error) => void): this;
  on(event: 'end', callback: () => void): this;
  pause(): void;
  resume(): void;
}
interface StreamedEntry {
  internalStream(type: 'uint8array'): ByteStream;
}

/** Unpacks a file, but stops as soon as there is more than the archive has stated. */
function unpack(entry: JSZipObject, size: number): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    const result = new Uint8Array(size);
    let length = 0;
    const stream = (entry as unknown as StreamedEntry).internalStream('uint8array');
    stream
      .on('data', (chunk) => {
        if (length + chunk.length > size) {
          stream.pause();
          reject(new Error(`The archive is damaged: ${entry.name} is larger than stated.`));
          return;
        }
        result.set(chunk, length);
        length += chunk.length;
      })
      .on('error', reject)
      .on('end', () => resolve(result.subarray(0, length)))
      .resume();
  });
}
