import { promises as fs } from 'fs';
import { join } from 'path';
import { app } from 'electron';
import { InMemoryEtagCache, etagCacheScope } from '@notes-app/sync';
import { writeJsonAtomic } from './writeJson.js';

type AllCaches = Record<string, Record<string, string>>;

// Resolve lazily so E2E userData overrides applied in index.ts take effect.
function cachePath(): string {
  return join(app.getPath('userData'), 'sync-etag-cache.json');
}

async function readAll(): Promise<AllCaches> {
  try {
    return JSON.parse(await fs.readFile(cachePath(), 'utf-8')) as AllCaches;
  } catch {
    return {};
  }
}

/** Serialises read-modify-write cycles on the file shared by all scopes. */
let writeQueue: Promise<unknown> = Promise.resolve();

/**
 * Disk-backed ETag cache keyed by vault path and server URL, so switching either
 * is safe and the last-acknowledged server state survives restarts (M7).
 */
export class FileEtagCache extends InMemoryEtagCache {
  private readonly scope: string;

  constructor(
    private readonly vaultPath: string,
    serverUrl: string,
  ) {
    super();
    this.scope = etagCacheScope(vaultPath, serverUrl);
  }

  override async load(): Promise<void> {
    const all = await readAll();
    this.fromJSON(all[this.scope] ?? {});
  }

  override persist(): Promise<void> {
    const write = writeQueue.then(async () => {
      const all = await readAll();
      // Entries of older versions were keyed by vault only and cannot be trusted.
      delete all[this.vaultPath];
      all[this.scope] = this.toJSON();
      await writeJsonAtomic(cachePath(), all);
    });
    writeQueue = write.catch(() => undefined);
    return write;
  }
}
