import type { Server } from 'node:http';

/** How long running requests may take to finish. `docker stop` kills after 10 seconds. */
const GRACE_MS = 5_000;

/**
 * Ends the process on SIGTERM and SIGINT. As process 1 of a container, Node.js would
 * otherwise ignore both.
 */
export function exitOnSignals(
  server: Pick<Server, 'close' | 'closeIdleConnections' | 'closeAllConnections'>,
  proc: Pick<NodeJS.Process, 'once' | 'exit'> = process,
): void {
  for (const signal of ['SIGTERM', 'SIGINT'] as const) {
    proc.once(signal, () => {
      server.close(() => proc.exit(0));
      // Clients keep a connection open after its last response.
      setInterval(() => server.closeIdleConnections(), 100).unref();
      setTimeout(() => server.closeAllConnections(), GRACE_MS).unref();
    });
  }
}
