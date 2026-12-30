import { promises as fs } from 'fs';
import { join } from 'path';
import { app } from 'electron';
import type { SyncSettings } from '@notes-app/common';
import { decryptToken, encryptToken } from './tokenVault.js';
import { writeJsonAtomic } from './writeJson.js';

/** Without a keyring the token stays in `syncToken`, readable for this user only. */
type StoredSync = SyncSettings & { encryptedToken?: string };

interface Settings {
  recentVaults: Array<{ path: string; name: string; lastOpened: string }>;
  /**
   * Sync settings per vault path. Two vaults must not share a server by accident: each
   * would receive the notes of the other one.
   */
  vaultSync?: Record<string, StoredSync>;
  /** Older versions had one setting for all vaults. */
  sync?: SyncSettings;
}

const DEFAULT_SYNC: SyncSettings = { syncMode: 'syncthing' };

// Resolve lazily: index.ts may override userData (E2E isolation) AFTER this module
// is imported, so reading the path at module load would capture the wrong directory.
function settingsPath(): string {
  return join(app.getPath('userData'), 'settings.json');
}

/** Assigns the former shared sync settings to the vault that was used last. */
function adoptSharedSync({ sync, ...settings }: Settings): Settings {
  const owner = settings.recentVaults[0]?.path;
  if (!sync || !owner) return settings;
  return { ...settings, vaultSync: { [owner]: sync, ...settings.vaultSync } };
}

async function load(): Promise<Settings> {
  try {
    const raw = await fs.readFile(settingsPath(), 'utf-8');
    return adoptSharedSync(JSON.parse(raw) as Settings);
  } catch {
    return { recentVaults: [] };
  }
}

async function protect({ syncToken, ...stored }: StoredSync): Promise<StoredSync> {
  if (!syncToken) return syncToken === undefined ? stored : { ...stored, syncToken };
  const encryptedToken = await encryptToken(syncToken);
  if (encryptedToken) return { ...stored, encryptedToken };
  return { ...stored, syncToken };
}

async function save(settings: Settings): Promise<void> {
  const vaultSync: Record<string, StoredSync> = {};
  // Also those written by versions that did not encrypt them.
  for (const [path, stored] of Object.entries(settings.vaultSync ?? {})) {
    vaultSync[path] = await protect(stored);
  }
  await writeJsonAtomic(settingsPath(), { ...settings, vaultSync });
}

export async function getRecentVaults() {
  const s = await load();
  return s.recentVaults;
}

export async function addRecentVault(vaultPath: string) {
  const s = await load();
  const name = vaultPath.split('/').pop() ?? vaultPath;
  s.recentVaults = [
    { path: vaultPath, name, lastOpened: new Date().toISOString() },
    ...s.recentVaults.filter((v) => v.path !== vaultPath),
  ].slice(0, 10);
  await save(s);
}

export async function getSyncConfig(vaultPath: string): Promise<SyncSettings> {
  const stored: StoredSync = (await load()).vaultSync?.[vaultPath] ?? DEFAULT_SYNC;
  const { encryptedToken, ...config } = stored;
  if (!encryptedToken) return config;
  const syncToken = await decryptToken(encryptedToken);
  return syncToken === null ? config : { ...config, syncToken };
}

export async function setSyncConfig(vaultPath: string, config: SyncSettings): Promise<void> {
  const s = await load();
  const old = s.vaultSync?.[vaultPath];
  const stored: StoredSync = { ...config };
  // The page got no token to send back if the keyring is locked. Keep it for later, but
  // never for another server.
  if (
    !config.syncToken &&
    old?.encryptedToken &&
    old.serverUrl === config.serverUrl &&
    (await decryptToken(old.encryptedToken)) === null
  ) {
    delete stored.syncToken;
    stored.encryptedToken = old.encryptedToken;
  }
  s.vaultSync = { ...s.vaultSync, [vaultPath]: stored };
  await save(s);
}
