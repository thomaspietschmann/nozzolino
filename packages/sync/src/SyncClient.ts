import type { ServerFileEntry, SyncTransport } from './syncTypes.js';

/** A failed request. `status` is unset when no complete HTTP response was received. */
export class SyncError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = 'SyncError';
  }
}

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

/**
 * HTTP client for the bundled sync server (ADR-0009). Uses the global `fetch`
 * (Node 22 + WebView) by default; a custom impl can be injected for tests.
 */
export class SyncClient implements SyncTransport {
  private readonly base: string;
  private readonly fetchImpl: FetchLike;

  constructor(
    baseUrl: string,
    private readonly token: string,
    fetchImpl?: FetchLike,
  ) {
    this.base = baseUrl.replace(/\/+$/, '');
    this.fetchImpl =
      fetchImpl ?? ((input, init) => fetch(input, init));
  }

  /** Runs a request step, turning network failures into a SyncError without status. */
  private async net<T>(step: Promise<T>): Promise<T> {
    try {
      return await step;
    } catch (err) {
      throw new SyncError(err instanceof Error ? err.message : String(err));
    }
  }

  private request(url: string, init?: RequestInit): Promise<Response> {
    return this.net(this.fetchImpl(url, init));
  }

  /** Reads a body as UTF-8, keeping a BOM so the text still hashes to its ETag. */
  private async readText(res: Response): Promise<string> {
    const bytes = await this.net(res.arrayBuffer());
    return new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes);
  }

  /** The bare ETag; proxies may quote it or mark it weak. */
  private etagOf(res: Response): string {
    return (res.headers.get('ETag') ?? '').replace(/^W\//, '').replace(/^"(.*)"$/, '$1');
  }

  private preconditions(ifMatch?: string): Record<string, string> {
    return ifMatch ? { 'If-Match': ifMatch } : { 'If-None-Match': '*' };
  }

  private authHeaders(extra?: Record<string, string>): Record<string, string> {
    return { Authorization: `Bearer ${this.token}`, ...extra };
  }

  private encodePath(path: string): string {
    // Encode each segment but keep the slashes between them.
    return path
      .split('/')
      .map((seg) => encodeURIComponent(seg))
      .join('/');
  }

  async health(): Promise<{ ok: boolean; version: string }> {
    const res = await this.request(`${this.base}/api/health`);
    if (!res.ok) throw new SyncError(`health failed: ${res.status}`, res.status);
    return (await res.json()) as { ok: boolean; version: string };
  }

  async listFiles(): Promise<ServerFileEntry[]> {
    const res = await this.request(`${this.base}/api/files`, {
      headers: this.authHeaders(),
    });
    if (!res.ok) throw new SyncError(`listFiles failed: ${res.status}`, res.status);
    const list: unknown = await this.net(res.json());
    // Anything but a well-formed list must not be mistaken for missing files.
    const valid =
      Array.isArray(list) &&
      list.every((e) => typeof e?.path === 'string' && typeof e?.etag === 'string');
    if (!valid) throw new SyncError('listFiles returned an unexpected response', res.status);
    return list as ServerFileEntry[];
  }

  async getFile(path: string): Promise<{ content: string; etag: string }> {
    const res = await this.request(`${this.base}/api/files/${this.encodePath(path)}`, {
      headers: this.authHeaders(),
    });
    if (!res.ok) throw new SyncError(`getFile ${path} failed: ${res.status}`, res.status);
    return { content: await this.readText(res), etag: this.etagOf(res) };
  }

  async putFile(
    path: string,
    content: string,
    ifMatch?: string,
  ): Promise<
    | { ok: true; etag: string }
    | { ok: false; conflict: true; serverContent: string; etag: string }
  > {
    const headers = this.authHeaders({
      'Content-Type': 'application/octet-stream',
      ...this.preconditions(ifMatch),
    });
    const res = await this.request(`${this.base}/api/files/${this.encodePath(path)}`, {
      method: 'PUT',
      headers,
      body: content,
    });
    if (res.status === 409) {
      return {
        ok: false,
        conflict: true,
        serverContent: await this.readText(res),
        etag: this.etagOf(res),
      };
    }
    if (!res.ok) throw new SyncError(`putFile ${path} failed: ${res.status}`, res.status);
    const body = (await this.net(res.json())) as { etag: string };
    return { ok: true, etag: body.etag };
  }

  async getBinary(path: string): Promise<{ bytes: Uint8Array; etag: string }> {
    const res = await this.request(`${this.base}/api/files/${this.encodePath(path)}`, {
      headers: this.authHeaders(),
    });
    if (!res.ok) throw new SyncError(`getBinary ${path} failed: ${res.status}`, res.status);
    return { bytes: new Uint8Array(await this.net(res.arrayBuffer())), etag: this.etagOf(res) };
  }

  async putBinary(
    path: string,
    bytes: Uint8Array,
    ifMatch?: string,
  ): Promise<{ ok: true; etag: string } | { ok: false; conflict: true; etag: string }> {
    const headers = this.authHeaders({
      'Content-Type': 'application/octet-stream',
      ...this.preconditions(ifMatch),
    });
    const res = await this.request(`${this.base}/api/files/${this.encodePath(path)}`, {
      method: 'PUT',
      headers,
      body: bytes as Uint8Array<ArrayBuffer>,
    });
    if (res.status === 409) {
      return { ok: false, conflict: true, etag: this.etagOf(res) };
    }
    if (!res.ok) throw new SyncError(`putBinary ${path} failed: ${res.status}`, res.status);
    const body = (await this.net(res.json())) as { etag: string };
    return { ok: true, etag: body.etag };
  }

  async deleteFile(path: string, ifMatch?: string): Promise<void> {
    const headers = this.authHeaders();
    if (ifMatch) headers['If-Match'] = ifMatch;
    const res = await this.request(`${this.base}/api/files/${this.encodePath(path)}`, {
      method: 'DELETE',
      headers,
    });
    // 404 is acceptable for an idempotent delete. A 409 (edited since) is thrown.
    if (!res.ok && res.status !== 404) {
      throw new SyncError(`deleteFile ${path} failed: ${res.status}`, res.status);
    }
  }
}
