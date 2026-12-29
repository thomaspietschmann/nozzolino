export interface ServerConfig {
  vaultDir: string;
  syncToken: string;
  port: number;
}

/** Placeholder shipped by earlier images; publicly known, so never accepted. */
const INSECURE_TOKEN = 'changeme';

/**
 * Parses runtime config from environment variables (ADR-0009).
 * Throws when SYNC_TOKEN is missing, blank, or the old public default.
 */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): ServerConfig {
  const vaultDir = env.VAULT_DIR ?? '/data';
  const syncToken = env.SYNC_TOKEN?.trim() ?? '';
  if (!syncToken || syncToken === INSECURE_TOKEN) {
    throw new Error(
      `SYNC_TOKEN must be set to a secret value (not empty and not '${INSECURE_TOKEN}').`,
    );
  }
  const port = Number.parseInt(env.PORT ?? '8080', 10);
  return { vaultDir, syncToken, port: Number.isNaN(port) ? 8080 : port };
}
