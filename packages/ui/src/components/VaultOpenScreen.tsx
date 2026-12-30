import { useEffect, useState } from 'react';
import type { FolderOverview } from '@notes-app/common';
import { useBack } from '../back.js';
import { useStore, errorMessage } from '../store.js';
import { ipc } from '../ipc.js';
import type { RecentVault } from '../ipc.js';
import { vaultName } from '../vaultUi.js';
import { Dialog, PRIMARY_BUTTON, SECONDARY_BUTTON } from './Dialog.js';

/** `onClose` is set when another vault is still open and the user can go back to it. */
export function VaultOpenScreen({ onClose }: { onClose?: () => void }) {
  const { openVault, vaultError, vaultRoot } = useStore();
  const [recent, setRecent] = useState<RecentVault[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** A folder with contents that waits for the user's consent. */
  const [pending, setPending] = useState<{ path: string; overview: FolderOverview } | null>(null);

  useEffect(() => {
    ipc.getRecentVaults().then((list) => setRecent(list ?? [])).catch(() => setRecent([]));
  }, []);

  useBack(onClose !== undefined && !loading, () => onClose?.());

  const run = async (task: () => Promise<void>) => {
    setLoading(true);
    setError(null);
    try {
      await task();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  };

  const handleOpen = () =>
    run(async () => {
      const path = await ipc.openFolder();
      if (!path) return;
      const overview = await ipc.inspectVault(path);
      if (overview && !overview.isEmpty) setPending({ path, overview });
      else await openVault(path);
    });

  const confirmPending = () => {
    if (!pending) return;
    setPending(null);
    void run(() => openVault(pending.path));
  };

  const shownError = error ?? vaultError;
  return (
    <div className="h-screen bg-white dark:bg-zinc-950 flex flex-col items-center justify-center text-zinc-900 dark:text-zinc-100">
      <div className="w-full max-w-sm px-6">
        {/* Logo / title */}
        <div className="text-center mb-10">
          <div className="text-5xl mb-4">📝</div>
          <h1 className="text-3xl font-bold">Nozzolino</h1>
          <p className="text-zinc-500 dark:text-zinc-400 mt-2 text-sm">Plain Markdown, your files, your sync</p>
        </div>

        {/* Open folder */}
        <button
          onClick={() => void handleOpen()}
          disabled={loading}
          data-testid="open-vault-btn"
          className="w-full py-3 rounded-xl bg-accent/80 hover:bg-accent text-white font-semibold transition-colors disabled:opacity-50"
        >
          {loading ? 'Opening…' : 'Open vault folder'}
        </button>
        {shownError && (
          <p role="alert" data-testid="vault-error" className="mt-3 text-xs text-rose-500 break-words">
            {shownError}
          </p>
        )}

        {/* Recent vaults */}
        {recent.length > 0 && (
          <div className="mt-8">
            <p className="text-xs text-zinc-400 dark:text-zinc-500 uppercase tracking-wider mb-3">Recent</p>
            <div className="space-y-1 max-h-[40vh] overflow-y-auto">
              {recent.map((v) => (
                <button
                  key={v.path}
                  data-testid="recent-vault"
                  onClick={() => void run(() => openVault(v.path))}
                  disabled={loading || v.path === vaultRoot}
                  className="w-full text-left px-4 py-3 rounded-lg bg-zinc-100 dark:bg-zinc-900 hover:bg-zinc-200 dark:hover:bg-zinc-800 transition-colors disabled:opacity-50"
                >
                  <div className="font-medium text-zinc-800 dark:text-zinc-200 text-sm">{v.name}</div>
                  <div className="text-xs text-zinc-400 dark:text-zinc-500 truncate mt-0.5">{v.path}</div>
                </button>
              ))}
            </div>
          </div>
        )}
        {onClose && (
          <button onClick={onClose} disabled={loading} className={`mt-6 w-full ${SECONDARY_BUTTON}`}>
            Back
          </button>
        )}
      </div>

      {pending && (
        <Dialog title={vaultName(pending.path)} onClose={() => setPending(null)}>
          <p data-testid="index-question">{indexQuestion(pending.overview)}</p>
          <div className="flex justify-end gap-2">
            <button className={SECONDARY_BUTTON} onClick={() => setPending(null)}>Cancel</button>
            <button autoFocus className={PRIMARY_BUTTON} onClick={confirmPending}>Open vault</button>
          </div>
        </Dialog>
      )}
    </div>
  );
}

function indexQuestion({ noteCount, complete }: FolderOverview): string {
  if (noteCount === 0 && complete) {
    return 'This folder contains files, but no Markdown notes. Use it as a vault?';
  }
  const files = noteCount === 1 && complete ? '1 Markdown file' : `${noteCount} Markdown files`;
  return `Index ${complete ? '' : 'at least '}${files} in this folder?`;
}
