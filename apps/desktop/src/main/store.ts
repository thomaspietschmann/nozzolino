import { promises as fs } from 'fs';
import { join } from 'path';
import { app } from 'electron';
import type { SyncSettings } from '@notes-app/common';
import { writeJsonAtomic } from './writeJson.js';

interface Settings {
  recentVaults: Array<{ path: string; name: string; lastOpened: string }>;
  /**
   * Sync settings per vault path. Two vaults must not share a server by accident: each
   * would receive the notes of the other one.
   */
  vaultSync?: Record<string, SyncSettings>;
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

async function save(settings: Settings): Promise<void> {
  await writeJsonAtomic(settingsPath(), settings);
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
  const s = await load();
  return s.vaultSync?.[vaultPath] ?? DEFAULT_SYNC;
}

export async function setSyncConfig(vaultPath: string, config: SyncSettings): Promise<void> {
  const s = await load();
  s.vaultSync = { ...s.vaultSync, [vaultPath]: config };
  await save(s);
}
