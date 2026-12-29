import type { NextFunction, Request, RequestHandler, Response } from 'express';

/** An error that maps to a specific HTTP status. */
export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

/** Forwards rejections of an async handler to the error middleware (Express 4 does not). */
export function asyncHandler(
  fn: (req: Request, res: Response) => Promise<void>,
): RequestHandler {
  return (req, res, next) => {
    fn(req, res).catch(next);
  };
}

/** JSON error responses; keeps the status of HTTP errors (e.g. 413), 500 otherwise. */
export function errorHandler(
  err: unknown,
  _req: Request,
  res: Response,
  next: NextFunction,
): void {
  if (res.headersSent) {
    next(err);
    return;
  }
  const status = (err as { status?: unknown } | null)?.status;
  if (typeof status === 'number' && status >= 400 && status < 500) {
    res.status(status).json({ error: err instanceof Error ? err.message : 'request failed' });
    return;
  }
  console.error(err);
  res.status(500).json({ error: 'internal error' });
}
