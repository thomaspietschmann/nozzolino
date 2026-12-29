import { useStore } from '../store.js';

/** Shown while no note is open: one hint in a fresh vault, otherwise next to nothing. */
export function EmptyState() {
  const hasNotes = useStore((s) => s.notes.length > 0);
  const createNote = useStore((s) => s.createNote);
  return (
    <div
      data-testid="empty-state"
      className="flex-1 flex items-center justify-center text-sm text-zinc-400 dark:text-zinc-500 select-none"
    >
      {hasNotes ? (
        'No note open'
      ) : (
        <button
          onClick={() => void createNote()}
          className="hover:text-zinc-600 dark:hover:text-zinc-300 transition-colors"
        >
          Create your first note
        </button>
      )}
    </div>
  );
}
