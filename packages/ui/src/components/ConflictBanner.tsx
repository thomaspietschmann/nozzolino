import type { ConflictRecord } from '@notes-app/common';
import { useStore } from '../store.js';
import { getMergeDraft } from '../mergeDrafts.js';

interface ConflictBannerProps {
  conflict: ConflictRecord;
}

export function ConflictBanner({ conflict }: ConflictBannerProps) {
  const { setActiveConflict, vaultRoot } = useStore();
  const started = getMergeDraft(vaultRoot, conflict.conflictFilePath) !== null;

  return (
    <div
      data-testid="conflict-banner"
      // The text says "tap"; the button is there for the keyboard.
      onClick={() => setActiveConflict(conflict)}
      className="flex items-center gap-3 px-4 py-2 cursor-pointer bg-red-50 dark:bg-red-950/60 border-b border-red-200 dark:border-red-800 text-sm shrink-0"
    >
      <span className="text-red-500 dark:text-red-400 font-medium shrink-0">⚠ Conflict</span>
      <span className="text-red-600 dark:text-red-300 flex-1">
        This note has a conflict — tap to review versions side by side
      </span>
      <button className="px-3 py-1 rounded-sm bg-red-700 hover:bg-red-600 text-white text-xs font-medium transition-colors shrink-0">
        {started ? 'Continue merging' : 'Review versions'}
      </button>
    </div>
  );
}
