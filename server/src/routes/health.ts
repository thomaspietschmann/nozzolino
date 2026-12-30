import { Router } from 'express';
import { serverProof } from '../auth';
import { getVersion } from '../version';

/**
 * GET /api/health → { ok, version }. No auth (reverse-proxy health checks).
 * With `?challenge=<hex>` also `proof`, see serverProof.
 */
export function healthRouter(syncToken: string): Router {
  const router = Router();
  router.get('/', (req, res) => {
    const { challenge } = req.query;
    const proof =
      typeof challenge === 'string' && /^[0-9a-f]{32}$/.test(challenge)
        ? serverProof(syncToken, challenge)
        : undefined;
    res.json({ ok: true, version: getVersion(), proof });
  });
  return router;
}
