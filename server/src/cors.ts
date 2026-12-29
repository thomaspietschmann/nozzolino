import type { NextFunction, Request, Response } from 'express';

/**
 * CORS for the Android WebView, which calls the API from https://localhost.
 * A wildcard origin is safe here: auth is an explicit bearer token, no cookies.
 * Must run before the auth middleware, since preflights carry no token.
 */
export function cors(req: Request, res: Response, next: NextFunction): void {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Expose-Headers', 'ETag');
  if (req.method === 'OPTIONS') {
    res.setHeader('Access-Control-Allow-Methods', 'GET, PUT, DELETE, OPTIONS');
    res.setHeader(
      'Access-Control-Allow-Headers',
      'Authorization, If-Match, If-None-Match, Content-Type',
    );
    res.setHeader('Access-Control-Max-Age', '600');
    res.status(204).end();
    return;
  }
  next();
}
