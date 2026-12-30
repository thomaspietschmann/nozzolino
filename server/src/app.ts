import express from 'express';
import type { Express } from 'express';
import { bearerAuth } from './auth';
import { cors } from './cors';
import { errorHandler } from './errors';
import { FileStore } from './store';
import { filesRouter } from './routes/files';
import { healthRouter } from './routes/health';

export interface AppOptions {
  vaultDir: string;
  syncToken: string;
}

/**
 * Builds the Express app without listening — used directly by tests (supertest)
 * and by index.ts for the real server.
 */
export function buildApp(opts: AppOptions): Express {
  const app = express();
  app.disable('x-powered-by');
  app.use('/api', cors);

  const store = new FileStore(opts.vaultDir);

  // Health is unauthenticated so reverse-proxy probes work.
  app.use('/api/health', healthRouter(opts.syncToken));
  // Everything under /api/files requires the bearer token. Bodies are read raw
  // (binary-safe, any content type) and only once the request is authorised.
  app.use(
    '/api/files',
    bearerAuth(opts.syncToken),
    express.raw({ type: () => true, limit: '50mb' }),
    filesRouter(store),
  );
  app.use(errorHandler);

  return app;
}
