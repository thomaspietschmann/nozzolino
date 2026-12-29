import { useStore } from '../store.js';
import { usePullToSync } from '../hooks/usePullToSync.js';

/** Pull down → force sync, with feedback at the top while pulling and syncing. */
export function PullToSync() {
  const { forceSync, manualSync, syncMode } = useStore();
  const progress = usePullToSync(forceSync);
  if (progress === null && !manualSync) return null;

  // Without the server, pulling looks for changes that Syncthing has delivered.
  const action = syncMode === 'server' ? 'sync' : 'check for changes';
  const label =
    progress === null
      ? syncMode === 'server'
        ? 'Syncing…'
        : 'Checking…'
      : `${progress < 1 ? 'Pull' : 'Release'} to ${action}`;
  return (
    <div
      role="status"
      data-testid="pull-to-sync"
      className="fixed top-14 left-1/2 -translate-x-1/2 z-50 px-3 py-1.5 rounded-full shadow-lg pointer-events-none text-xs bg-white dark:bg-zinc-800 border border-zinc-300 dark:border-zinc-700 text-zinc-700 dark:text-zinc-300"
      style={{ opacity: progress === null ? 1 : 0.3 + 0.7 * progress }}
    >
      {label}
    </div>
  );
}
