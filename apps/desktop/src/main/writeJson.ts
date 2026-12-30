import { promises as fs } from 'fs';
import { dirname } from 'path';

/**
 * Writes a JSON file via temp file + rename, so a crash never leaves a torn file. Only the
 * user can read it, because settings may contain the sync token.
 */
export async function writeJsonAtomic(path: string, value: unknown): Promise<void> {
  await fs.mkdir(dirname(path), { recursive: true });
  const tmp = `${path}.${crypto.randomUUID()}.tmp`;
  try {
    await fs.writeFile(tmp, JSON.stringify(value, null, 2), { mode: 0o600 });
    await fs.rename(tmp, path);
  } catch (err) {
    await fs.rm(tmp, { force: true });
    throw err;
  }
}
