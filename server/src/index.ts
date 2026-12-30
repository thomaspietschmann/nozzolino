import { accessSync, constants, statSync } from 'node:fs';
import { buildApp } from './app';
import { loadConfig } from './config';
import type { ServerConfig } from './config';
import { exitOnSignals } from './shutdown';
import { getVersion } from './version';

function loadConfigOrExit(): ServerConfig {
  try {
    const config = loadConfig();
    if (!statSync(config.vaultDir).isDirectory()) {
      throw new Error(`VAULT_DIR is not a directory: ${config.vaultDir}`);
    }
    try {
      accessSync(config.vaultDir, constants.R_OK | constants.W_OK);
    } catch {
      throw new Error(
        `no write access to ${config.vaultDir} as user ${process.getuid?.()}. Give the folder ` +
          'to this user (chown -R), or start the container with --user.',
      );
    }
    return config;
  } catch (err) {
    console.error(`Refusing to start: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}

const config = loadConfigOrExit();
const app = buildApp({ vaultDir: config.vaultDir, syncToken: config.syncToken });

const server = app.listen(config.port, (err) => {
  if (err) {
    console.error(`Refusing to start: ${err.message}`);
    process.exit(1);
  }
  console.log(
    `notes-app sync server v${getVersion()} listening on :${config.port} (vault: ${config.vaultDir})`,
  );
});
exitOnSignals(server);
