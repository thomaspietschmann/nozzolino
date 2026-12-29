import { useEffect } from 'react';
import { ipc } from '../ipc.js';
import { useStore } from '../store.js';
import { handleFileChanged } from '../fileEvents.js';

/** The network is often reported before the server can be reached, e.g. over a VPN. */
const RECONNECT_DELAYS_MS = [0, 5_000, 15_000];

/**
 * Applies what the main process / bridge reports about files and sync. Used once at the
 * root: conflicts and the first sync status arrive while the vault is still opening.
 */
export function useSyncEvents(): void {
  useEffect(() => {
    const store = useStore.getState;
    void store().loadSyncMode().catch(() => undefined);

    let reconnect = 0;
    const onOnline = async () => {
      const attempt = ++reconnect;
      store().setOnline(true);
      if (store().syncMode !== 'server') return;
      for (const delay of RECONNECT_DELAYS_MS) {
        if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay));
        if (attempt !== reconnect) return;
        await ipc.forceSync(false).catch(() => undefined);
        const { syncStatus } = store();
        if (syncStatus !== 'error' && syncStatus !== 'offline') return;
      }
    };
    const online = () => void onOnline();
    const offline = () => {
      reconnect++;
      store().setOnline(false);
    };
    window.addEventListener('online', online);
    window.addEventListener('offline', offline);

    const unsubscribe = [
      ipc.onFileChanged((event) => void handleFileChanged(event)),
      ipc.onFileDeleted((relativePath) => store().removeNoteRecord(relativePath)),
      ipc.onConflictDetected((record) => store().addConflict(record)),
      ipc.onConflictRemoved((conflictFilePath) => store().removeConflict(conflictFilePath)),
      ipc.onSyncStatusChanged((report) => store().setSyncReport(report)),
    ];
    return () => {
      reconnect++;
      window.removeEventListener('online', online);
      window.removeEventListener('offline', offline);
      for (const off of unsubscribe) off();
    };
  }, []);
}
