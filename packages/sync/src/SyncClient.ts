import { needsProof, newChallenge, serverProof } from './serverProof.js';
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

/** Time for requests without a large body, and for the first response byte of the others. */
const REQUEST_TIMEOUT_MS = 60_000;
/** Also decides how long a pass takes to notice that the connection is gone. */
const HEALTH_TIMEOUT_MS = 15_000;
/** Attachments get extra time as if the connection were this slow (bytes per second). */
const MIN_TRANSFER_RATE = 50_000;
/** Never synced, because it is hidden, so it does not exist on the server. */
const PROBE_PATH = '.connection-test';
/**
 * How long a server that has proven itself is trusted. Shorter than the time between two
 * passes, because the device may be in another network by then.
 */
const PROOF_LIFETIME_MS = 30_000;
/** For a response body whose size is not announced. */
const UNKNOWN_SIZE_TIMEOUT_MS = 10 * 60_000;

const transferTimeout = (bytes: number): number =>
  REQUEST_TIMEOUT_MS + (bytes / MIN_TRANSFER_RATE) * 1000;

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

/**
 * HTTP client for the bundled sync server (ADR-0009). Uses the global `fetch`
 * (Node 22 + WebView) by default; a custom impl can be injected for tests.
 */
export class SyncClient implements SyncTransport {
  private readonly base: string;
  private readonly fetchImpl: FetchLike;
  private readonly needsProof: boolean;
  /** Until when the server counts as proven (epoch ms). */
  private provenUntil = 0;
  private readonly running = new Set<AbortController>();
  /** Cancels the body download that belongs to a response. */
  private readonly controllers = new WeakMap<Response, AbortController>();

  constructor(
    baseUrl: string,
    private readonly token: string,
    fetchImpl?: FetchLike,
  ) {
    this.base = baseUrl.replace(/\/+$/, '');
    this.needsProof = needsProof(this.base);
    this.fetchImpl =
      fetchImpl ?? ((input, init) => fetch(input, init));
  }

  /** Cancels all running requests, e.g. because the vault is about to be switched. */
  abort(): void {
    for (const controller of this.running) controller.abort(new Error('Request cancelled'));
  }

  /**
   * Runs a request step, turning network failures into a SyncError without status. Fails
   * after `timeoutMs` even if the platform ignores the abort signal: a request that hangs
   * must not block whoever waits for the sync pass.
   */
  private async net<T>(
    step: Promise<T>,
    controller: AbortController,
    timeoutMs: number,
  ): Promise<T> {
    const { signal } = controller;
    let onAbort = (): void => {};
    const aborted = new Promise<never>((_, reject) => {
      onAbort = () => reject(signal.reason);
      if (signal.aborted) onAbort();
      else signal.addEventListener('abort', onAbort);
    });
    const timer = setTimeout(() => controller.abort(new Error('Request timed out')), timeoutMs);
    this.running.add(controller);
    try {
      return await Promise.race([step, aborted]);
    } catch (err) {
      this.provenUntil = 0; // maybe the network has changed
      if (err instanceof SyncError) throw err;
      throw new SyncError(err instanceof Error ? err.message : String(err));
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
      this.running.delete(controller);
    }
  }

  private async request(
    url: string,
    init?: RequestInit,
    timeoutMs = REQUEST_TIMEOUT_MS,
  ): Promise<Response> {
    const controller = new AbortController();
    const res = await this.net(
      this.send(url, { ...init, signal: controller.signal }),
      controller,
      timeoutMs,
    );
    this.controllers.set(res, controller);
    return res;
  }

  /** Reads a response body, with a time limit that depends on its size. */
  private body<T>(res: Response, read: () => Promise<T>): Promise<T> {
    const length = res.headers.get('Content-Length');
    const timeout = length === null ? UNKNOWN_SIZE_TIMEOUT_MS : transferTimeout(Number(length) || 0);
    return this.net(read(), this.controllers.get(res) ?? new AbortController(), timeout);
  }

  /** Reads a body as UTF-8, keeping a BOM so the text still hashes to its ETag. */
  private async readText(res: Response): Promise<string> {
    const bytes = await this.body(res, () => res.arrayBuffer());
    return new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes);
  }

  /** The bare ETag; proxies may quote it or mark it weak. */
  private etagOf(res: Response): string {
    return (res.headers.get('ETag') ?? '').replace(/^W\//, '').replace(/^"(.*)"$/, '$1');
  }

  private preconditions(ifMatch?: string): Record<string, string> {
    return ifMatch ? { 'If-Match': ifMatch } : { 'If-None-Match': '*' };
  }

  /** Rejects instead of sending the token to a server that has not proven itself. */
  private async send(url: string, init: RequestInit): Promise<Response> {
    const hasToken = init.headers !== undefined && 'Authorization' in init.headers;
    if (hasToken && this.needsProof && Date.now() >= this.provenUntil) await this.health();
    return this.fetchImpl(url, init);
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
    const challenge = this.needsProof ? newChallenge() : null;
    const res = await this.request(
      `${this.base}/api/health${challenge ? `?challenge=${challenge}` : ''}`,
      // Following a redirect would let another device pass on the proof of the right server.
      challenge ? { redirect: 'manual' } : undefined,
      HEALTH_TIMEOUT_MS,
    );
    // Browsers hide the status of a redirect that is not followed.
    if (challenge && (res.type === 'opaqueredirect' || (res.status >= 300 && res.status < 400))) {
      throw new SyncError('the server redirects to another address; enter that one, e.g. with https://');
    }
    if (!res.ok) throw new SyncError(`health failed: ${res.status}`, res.status);
    type Health = { ok: boolean; version: string; proof?: unknown };
    const health = (await this.body(res, () => res.json())) as Health;
    if (challenge) await this.checkProof(health, challenge);
    return health;
  }

  private async checkProof(health: { proof?: unknown } | null, challenge: string): Promise<void> {
    this.provenUntil = 0;
    if (health?.proof === undefined) {
      throw new SyncError(
        'no notes-app sync server with this address in the current network, or its version is ' +
          'too old for http://',
      );
    }
    if (health.proof !== (await serverProof(this.token, challenge))) {
      throw new SyncError('the server has another token, or it is not yours');
    }
    this.provenUntil = Date.now() + PROOF_LIFETIME_MS;
  }

  /**
   * Checks address and token; rejects with a message for the user. Health needs no token,
   * so this also asks for a file that does not exist: only the right token gets as far as 404.
   */
  async test(): Promise<{ ok: boolean; version: string }> {
    const health = await this.health();
    if (health?.ok !== true) throw new SyncError('This is not a notes-app sync server');
    const res = await this.request(
      `${this.base}/api/files/${encodeURIComponent(PROBE_PATH)}`,
      { headers: this.authHeaders() },
      HEALTH_TIMEOUT_MS,
    );
    if (res.status === 401 || res.status === 403) {
      throw new SyncError('The sync server rejected the token', res.status);
    }
    if (!res.ok && res.status !== 404) {
      throw new SyncError(`The sync server reported an error (${res.status})`, res.status);
    }
    return health;
  }

  async listFiles(): Promise<ServerFileEntry[]> {
    const res = await this.request(`${this.base}/api/files`, {
      headers: this.authHeaders(),
    });
    if (!res.ok) throw new SyncError(`listFiles failed: ${res.status}`, res.status);
    const list: unknown = await this.body(res, () => res.json());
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
    const res = await this.request(
      `${this.base}/api/files/${this.encodePath(path)}`,
      { method: 'PUT', headers, body: content },
      transferTimeout(new TextEncoder().encode(content).length),
    );
    if (res.status === 409) {
      return {
        ok: false,
        conflict: true,
        serverContent: await this.readText(res),
        etag: this.etagOf(res),
      };
    }
    if (!res.ok) throw new SyncError(`putFile ${path} failed: ${res.status}`, res.status);
    const body = (await this.body(res, () => res.json())) as { etag: string };
    return { ok: true, etag: body.etag };
  }

  async getBinary(path: string): Promise<{ bytes: Uint8Array; etag: string }> {
    const res = await this.request(`${this.base}/api/files/${this.encodePath(path)}`, {
      headers: this.authHeaders(),
    });
    if (!res.ok) throw new SyncError(`getBinary ${path} failed: ${res.status}`, res.status);
    return { bytes: new Uint8Array(await this.body(res, () => res.arrayBuffer())), etag: this.etagOf(res) };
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
    const res = await this.request(
      `${this.base}/api/files/${this.encodePath(path)}`,
      { method: 'PUT', headers, body: bytes as Uint8Array<ArrayBuffer> },
      transferTimeout(bytes.length),
    );
    if (res.status === 409) {
      return { ok: false, conflict: true, etag: this.etagOf(res) };
    }
    if (!res.ok) throw new SyncError(`putBinary ${path} failed: ${res.status}`, res.status);
    const body = (await this.body(res, () => res.json())) as { etag: string };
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
