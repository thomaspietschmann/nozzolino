import { useStore } from '../store.js';

/** Shown while the open note has changes that could not be written to disk. */
export function SaveErrorBanner() {
  const { saveError, flushPendingEdits, discardPendingEdits } = useStore();
  if (!saveError) return null;

  const buttonClass =
    'shrink-0 px-2 py-1 rounded-sm border border-rose-400/60 hover:bg-rose-500/20 transition-colors';
  return (
    <div
      role="alert"
      data-testid="save-error"
      className="flex items-center gap-3 px-6 py-2 text-xs bg-rose-500/10 border-b border-rose-500/30 text-rose-600 dark:text-rose-300"
    >
      <span className="flex-1 min-w-0 break-words">
        Your changes could not be saved: {saveError}
      </span>
      <button className={buttonClass} onClick={() => void flushPendingEdits()}>
        Retry
      </button>
      <button className={buttonClass} onClick={() => void discardPendingEdits()}>
        Discard changes
      </button>
    </div>
  );
}
