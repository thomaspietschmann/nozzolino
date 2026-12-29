import type { VaultFS } from './VaultFS.js';

export type PathLock = <T>(vaultFS: VaultFS, key: string, task: () => Promise<T>) => Promise<T>;

/**
 * Creates an independent lock registry. Tasks with the same vaultFS + key run
 * strictly one after another; a failed task does not block the next one.
 * Not reentrant: never take the same key twice from within one registry.
 */
export function createPathLock(): PathLock {
  const chains = new WeakMap<VaultFS, Map<string, Promise<unknown>>>();

  return async (vaultFS, key, task) => {
    let byKey = chains.get(vaultFS);
    if (!byKey) chains.set(vaultFS, (byKey = new Map()));
    const previous = byKey.get(key) ?? Promise.resolve();
    const run = previous.then(task, task);
    byKey.set(key, run);
    try {
      return await run;
    } finally {
      if (byKey.get(key) === run) byKey.delete(key);
    }
  };
}
