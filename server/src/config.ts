export interface ServerConfig {
  vaultDir: string;
  syncToken: string;
  port: number;
}

/**
 * Half of what `openssl rand -hex 32` prints. The token is the only protection of the notes,
 * and nothing locks out somebody who keeps guessing.
 */
const MIN_TOKEN_LENGTH = 32;

/**
 * Parses runtime config from environment variables (ADR-0009).
 * Throws when SYNC_TOKEN is missing or short enough to be guessed.
 */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): ServerConfig {
  const vaultDir = env.VAULT_DIR ?? '/data';
  const syncToken = env.SYNC_TOKEN?.trim() ?? '';
  if (syncToken.length < MIN_TOKEN_LENGTH) {
    throw new Error(
      `SYNC_TOKEN must be a random value of at least ${MIN_TOKEN_LENGTH} characters. ` +
        'Create one with: openssl rand -hex 32',
    );
  }
  const port = Number.parseInt(env.PORT ?? '8080', 10);
  return { vaultDir, syncToken, port: Number.isNaN(port) ? 8080 : port };
}
