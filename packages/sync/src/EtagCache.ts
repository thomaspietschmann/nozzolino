import type { EtagCache } from './syncTypes.js';

/**
 * Key under which the ETags of one vault/server pair are stored. ETags only mean
 * something for that exact pair: reusing them for another vault or server would
 * make files that never existed there look deleted.
 */
export function etagCacheScope(vaultId: string, serverUrl: string): string {
  let url = serverUrl.trim();
  try {
    url = new URL(url).href; // lower-cases scheme + host, drops default ports
  } catch {
    /* keep the raw text; an unusable URL never syncs anyway */
  }
  return `${vaultId}|${url.replace(/\/+$/, '')}`;
}

/** In-memory ETag cache. Used directly in tests; base for persistent variants. */
export class InMemoryEtagCache implements EtagCache {
  protected map = new Map<string, string>();

  async load(): Promise<void> {
    /* nothing to load */
  }
  get(path: string): string | undefined {
    return this.map.get(path);
  }
  set(path: string, etag: string): void {
    this.map.set(path, etag);
  }
  delete(path: string): void {
    this.map.delete(path);
  }
  keys(): string[] {
    return [...this.map.keys()];
  }
  async persist(): Promise<void> {
    /* nothing to persist */
  }
  /** Snapshot for persistence subclasses. */
  toJSON(): Record<string, string> {
    return Object.fromEntries(this.map);
  }
  /** Load from a plain object (used by persistent subclasses). */
  fromJSON(obj: Record<string, string>): void {
    this.map = new Map(Object.entries(obj));
  }
}
