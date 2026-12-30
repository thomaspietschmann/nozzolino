import { useEffect, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import { useBack } from '../back.js';
import { useStore } from '../store.js';
import { syncIndicator } from '../syncIndicator.js';
import type { DotState } from '../syncIndicator.js';

// Requirements: solid green, yellow and red, and a hollow red circle without a network.
const DOT_STYLE: Record<DotState, string> = {
  synced: 'bg-emerald-500',
  syncing: 'bg-amber-400',
  error: 'bg-red-500',
  offline: 'border-2 border-red-500 bg-transparent',
  unmanaged: 'border border-zinc-400 dark:border-zinc-500 bg-zinc-400/40',
};

/**
 * The status dot in the top right corner of every screen, also above overlays, and the
 * panel with the details. Headers leave this corner free.
 */
export function SyncIndicator() {
  const store = useStore();
  const { dot, title } = syncIndicator(store);
  const { showSyncPanel, setSyncPanelOpen } = store;
  const ref = useRef<HTMLDivElement>(null);
  useBack(showSyncPanel, () => setSyncPanelOpen(false));

  useEffect(() => {
    if (!showSyncPanel) return;
    const onPointerDown = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) setSyncPanelOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setSyncPanelOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [showSyncPanel, setSyncPanelOpen]);

  return (
    <div ref={ref}>
      <button
        type="button"
        data-testid="sync-dot"
        data-state={dot}
        title={title}
        aria-label={`Sync status: ${title}`}
        onClick={() => setSyncPanelOpen(!showSyncPanel)}
        // On macOS the title bar area drags the window and would swallow the click.
        style={{ WebkitAppRegion: 'no-drag' } as CSSProperties}
        className="fixed top-0 right-0 z-[60] w-12 h-12 md:w-8 md:h-9 flex items-center justify-center"
      >
        <span className={`w-2.5 h-2.5 rounded-full ${DOT_STYLE[dot]}`} />
      </button>
      {showSyncPanel && <SyncPanel />}
    </div>
  );
}

const BUTTON =
  'px-3 py-1.5 rounded-sm border border-zinc-300 dark:border-zinc-700 text-xs text-zinc-700 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800 transition-colors disabled:opacity-50';

function SyncPanel() {
  const store = useStore();
  const { conflicts, notes, vaultRoot, syncMode, syncRunning, lastSyncedAt, heldDeletes } = store;
  const { title, detail } = syncIndicator(store);
  const canSync = !!vaultRoot && syncMode === 'server';

  return (
    <section
      data-testid="sync-panel"
      aria-label="Sync status"
      className="fixed top-12 md:top-8 right-2 z-[60] w-80 max-w-[calc(100vw-1rem)] max-h-[70vh] overflow-y-auto rounded-lg border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-zinc-800 dark:text-zinc-200 shadow-xl p-4 space-y-3 text-sm"
    >
      <div>
        <h2 className="font-medium">{title}</h2>
        {detail && (
          <p
            data-testid="sync-detail"
            className="mt-1 text-xs text-zinc-500 dark:text-zinc-400 whitespace-pre-line break-words"
          >
            {detail}
          </p>
        )}
        {canSync && (
          <p data-testid="last-synced" className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
            {lastSyncedAt
              ? `Last synced: ${new Date(lastSyncedAt).toLocaleString()}`
              : 'Not synced yet'}
          </p>
        )}
      </div>

      {heldDeletes && <HeldDeletesQuestion key={JSON.stringify(heldDeletes)} />}

      {conflicts.length > 0 && (
        <ul className="-mx-4 border-y border-zinc-200 dark:border-zinc-800">
          {conflicts.map((c) => (
            <li key={c.conflictFilePath}>
              <button
                onClick={() => void store.openConflict(c)}
                className="w-full text-left px-4 py-2 hover:bg-zinc-100 dark:hover:bg-zinc-800 transition-colors"
              >
                <span className="block truncate">
                  {notes.find((n) => n.path === c.notePath)?.title ?? c.notePath}
                </span>
                <span className="block text-xs text-zinc-500 dark:text-zinc-400">
                  Conflict found {new Date(c.detectedAt).toLocaleString()}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}

      {canSync && (
        <button
          data-testid="sync-now"
          className={BUTTON}
          disabled={store.manualSync}
          onClick={() => void store.forceSync()}
        >
          {store.manualSync || syncRunning ? 'Syncing…' : 'Sync now'}
        </button>
      )}
    </section>
  );
}

/** Asks what to do about deletions that sync has held back. Deleting takes two taps. */
function HeldDeletesQuestion() {
  const { heldDeletes, resolveHeldDeletes, setNotice } = useStore();
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  if (!heldDeletes) return null;

  const { local, remote } = heldDeletes;
  const count = local.length + remote.length;
  const answer = async (action: 'delete' | 'restore') => {
    setBusy(true);
    try {
      await resolveHeldDeletes(action);
    } catch (err) {
      setNotice({ text: `Sync failed: ${String(err)}`, isError: true });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div data-testid="held-deletes" className="space-y-2 text-xs">
      <FileList title="Missing on the server, still in this vault:" paths={local} />
      <FileList title="Missing in this vault, still on the server:" paths={remote} />
      <p>
        If you did not delete them yourself, check the server and the vault folder first. Nothing
        is synced until you decide.
      </p>
      <div className="flex flex-wrap gap-2">
        <button
          data-testid="held-restore"
          className={BUTTON}
          disabled={busy}
          onClick={() => void answer('restore')}
        >
          Restore files
        </button>
        <button
          data-testid="held-delete"
          className={`${BUTTON} border-red-500 text-red-600 dark:border-red-500 dark:text-red-400`}
          disabled={busy}
          onClick={() => (confirming ? void answer('delete') : setConfirming(true))}
        >
          {confirming ? `Really delete ${count} file(s) everywhere?` : 'Delete files…'}
        </button>
      </div>
    </div>
  );
}

function FileList({ title, paths }: { title: string; paths: string[] }) {
  if (paths.length === 0) return null;
  return (
    <div>
      <p>{title}</p>
      <ul className="mt-1 max-h-32 overflow-y-auto text-zinc-500 dark:text-zinc-400">
        {paths.map((path) => (
          <li key={path} className="truncate">
            {path}
          </li>
        ))}
      </ul>
    </div>
  );
}
