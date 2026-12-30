import { Router } from 'express';
import type { Request } from 'express';
import type { FileStore } from '../store';
import { sanitizeRelPath } from '../paths';

/** The remaining path including slashes; also none, so that it gets a 400 like other bad paths. */
const ANY_PATH = '/{*path}';

/** Express hands over the decoded segments. */
function requestedPath(req: Request<{ path?: string[] }>): string {
  return req.params.path?.join('/') ?? '';
}

/**
 * File sync routes (ADR-0009):
 *   GET    /api/files            → [{ path, etag, mtime }]
 *   GET    /api/files/*          → file content (binary), ETag header
 *   PUT    /api/files/*          → upload; If-Match for conflict check → 409,
 *                                  If-None-Match: * to only create → 409
 *   DELETE /api/files/*          → delete file; If-Match for conflict check → 409
 */
export function filesRouter(store: FileStore): Router {
  const router = Router();

  router.get('/', async (_req, res) => {
    const list = await store.list();
    res.json(list);
  });

  router.get(ANY_PATH, async (req, res) => {
    const rel = sanitizeRelPath(requestedPath(req));
    if (rel == null) {
      res.status(400).json({ error: 'invalid path' });
      return;
    }
    const result = await store.read(rel);
    if (!result) {
      res.status(404).json({ error: 'not found' });
      return;
    }
    res.setHeader('ETag', result.etag);
    res.setHeader('Content-Type', 'application/octet-stream');
    res.send(result.content);
  });

  router.put(ANY_PATH, async (req, res) => {
    const rel = sanitizeRelPath(requestedPath(req));
    if (rel == null) {
      res.status(400).json({ error: 'invalid path' });
      return;
    }
    const ifMatch = req.header('If-Match');
    const createOnly = req.header('If-None-Match') === '*';
    const body = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    await store.exclusive(async () => {
      const current = await store.etagFor(rel);
      // Conflict: file exists, caller provided a stale ETag or expected no file.
      if (current != null && (createOnly || (ifMatch != null && ifMatch !== current))) {
        const server = await store.read(rel);
        res.status(409);
        if (server) res.setHeader('ETag', server.etag);
        res.setHeader('Content-Type', 'application/octet-stream');
        res.send(server ? server.content : Buffer.alloc(0));
        return;
      }
      const entry = await store.write(rel, body);
      res.setHeader('ETag', entry.etag);
      res.json(entry);
    });
  });

  router.delete(ANY_PATH, async (req, res) => {
    const rel = sanitizeRelPath(requestedPath(req));
    if (rel == null) {
      res.status(400).json({ error: 'invalid path' });
      return;
    }
    const ifMatch = req.header('If-Match');
    await store.exclusive(async () => {
      const current = await store.etagFor(rel);
      if (current != null && ifMatch != null && ifMatch !== current) {
        // The file changed since the caller last saw it: an edit beats a delete.
        res.setHeader('ETag', current);
        res.status(409).json({ error: 'conflict' });
        return;
      }
      const existed = await store.delete(rel);
      if (!existed) {
        res.status(404).json({ error: 'not found' });
        return;
      }
      res.json({ ok: true });
    });
  });

  return router;
}
