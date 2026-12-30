import { createHmac, timingSafeEqual } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';

/** How long the answer to a wrong token takes. */
const REJECT_DELAY_MS = 500;

/**
 * Bearer-token auth middleware (ADR-0009). Single static token, no rotation. Wrong tokens are
 * answered slowly rather than locked out by address: behind a reverse proxy all clients have
 * the same one, so anybody could lock out the owner.
 */
export function bearerAuth(token: string, rejectDelayMs = REJECT_DELAY_MS) {
  const expected = Buffer.from(`Bearer ${token}`);
  return (req: Request, res: Response, next: NextFunction): void => {
    const given = Buffer.from(req.header('Authorization') ?? '');
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
      setTimeout(() => res.status(401).json({ error: 'unauthorized' }), rejectDelayMs);
      return;
    }
    next();
  };
}

/**
 * Proves to a client that this server knows the token, without sending it. Clients ask for it
 * before they send the token over plain HTTP: in another network the same address may belong to
 * somebody else. Same as serverProof in packages/sync and ServerApi.kt.
 */
export function serverProof(token: string, challenge: string): string {
  return createHmac('sha256', token).update(`notes-app sync server\n${challenge}`).digest('hex');
}
