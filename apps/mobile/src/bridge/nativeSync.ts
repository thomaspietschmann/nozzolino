import { Capacitor, registerPlugin } from '@capacitor/core';
import { App } from '@capacitor/app';
import type { SyncSettings } from '@notes-app/common';
import { InMemoryEtagCache } from '@notes-app/sync';

/** Mirrors the @PluginMethod signatures of SyncPlugin.kt. */
interface SyncPluginProxy {
  setConfig(options: { url: string; token: string; mode: string; vaultUri: string }): Promise<void>;
  start(): Promise<void>;
  stop(): Promise<{ idle: boolean }>;
  getEtags(options: EtagScope): Promise<{ etags: Record<string, string> }>;
  setEtags(options: EtagScope & { etags: Record<string, string> }): Promise<void>;
  requestNotificationPermission(): Promise<{ granted: boolean }>;
}

interface EtagScope {
  vaultUri: string;
  serverUrl: string;
}

const NativeSyncPlugin = registerPlugin<SyncPluginProxy>('SyncPlugin');

const PERMISSION_ASKED_KEY = 'notes-app:notificationPermissionAsked';

/**
 * ETag cache backed by the native store, so that the JS engine and the native background
 * pass agree on what was last synced. The store is scoped to vault + server.
 */
export class NativeEtagCache extends InMemoryEtagCache {
  constructor(private readonly scope: EtagScope) {
    super();
  }

  /** Rejects if the store is unavailable, which aborts the sync pass. */
  override async load(): Promise<void> {
    const { etags } = await NativeSyncPlugin.getEtags(this.scope);
    this.fromJSON(etags);
  }

  override async persist(): Promise<void> {
    await NativeSyncPlugin.setEtags({ ...this.scope, etags: this.toJSON() });
  }
}

/** The JS engine's side of the hand-off. */
export interface ForegroundSync {
  /** Stop the timer and wait for a running pass. */
  pause(): Promise<void>;
  /** Restart the timer and sync at once. */
  resume(): void;
}

let foreground: ForegroundSync | null = null;
let appActive = true;
let nativeEligible = false;
/** Serialises transitions, so quick app switches cannot overlap. */
let transitions: Promise<void> = Promise.resolve();

/**
 * Hands the vault between the JS engine (app visible) and native background sync (app
 * hidden). Running both at once would race writes against the same files. Native also
 * enforces this itself, see SyncOwnership.kt. No-op off native.
 */
export function registerSyncHandoff(sync: ForegroundSync): void {
  if (!Capacitor.isNativePlatform()) return;
  foreground = sync;
  void App.addListener('appStateChange', ({ isActive }) => {
    appActive = isActive;
    transitions = transitions
      .then(isActive ? enterForeground : enterBackground)
      .catch((err) => console.warn('[bridge] sync hand-off failed:', err));
  });
}

async function enterBackground(): Promise<void> {
  if (appActive) return;
  await foreground?.pause();
  // The user may have come back while the last JS pass was finishing.
  if (!appActive && nativeEligible) await NativeSyncPlugin.start();
}

async function enterForeground(): Promise<void> {
  if (!appActive) return;
  await stopNativeSync();
  if (appActive) foreground?.resume();
}

/** Resolves once no native pass is running. Never rejects. */
export async function stopNativeSync(): Promise<void> {
  if (!Capacitor.isNativePlatform()) return;
  try {
    await NativeSyncPlugin.stop();
  } catch (err) {
    console.warn('[bridge] native sync stop failed:', err);
  }
}

/**
 * Forwards the config to native, which schedules or cancels the periodic background sync.
 * This does not start a pass: the JS engine owns the vault while the app is visible.
 */
export async function configureNativeSync(
  config: SyncSettings,
  vaultUri: string | null,
): Promise<void> {
  if (!Capacitor.isNativePlatform()) return;
  const options = {
    url: config.serverUrl ?? '',
    token: config.syncToken ?? '',
    mode: config.syncMode ?? 'none',
    vaultUri: vaultUri ?? '',
  };
  nativeEligible =
    options.mode === 'server' && !!options.url && !!options.token && !!options.vaultUri;
  try {
    await NativeSyncPlugin.setConfig(options);
    if (nativeEligible) await askForNotificationsOnce();
  } catch (err) {
    console.warn('[bridge] native sync config forward failed:', err);
  }
}

/** Asks while the app is visible; background sync also works without the permission. */
async function askForNotificationsOnce(): Promise<void> {
  if (localStorage.getItem(PERMISSION_ASKED_KEY)) return;
  localStorage.setItem(PERMISSION_ASKED_KEY, '1');
  await NativeSyncPlugin.requestNotificationPermission();
}
