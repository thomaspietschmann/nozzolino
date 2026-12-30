import { useState } from 'react';
import { useBack } from '../back.js';
import { useStore } from '../store.js';
import { confirmDeleteNote } from './ContextMenu.js';

/** Actions for the open note that otherwise need a keyboard or a right click. */
export function NoteMenu({ buttonClass }: { buttonClass: string }) {
  const { activeNoteId, notes } = useStore();
  const [menuOpen, setMenuOpen] = useState(false);
  const note = notes.find((n) => n.id === activeNoteId);
  useBack(menuOpen, () => setMenuOpen(false));

  const onDetails = async () => {
    setMenuOpen(false);
    const { graphOpen, showFrontmatterPanel, setGraphOpen, toggleFrontmatterPanel } =
      useStore.getState();
    // The panel belongs to the editor view, which the graph hides.
    if (graphOpen) await setGraphOpen(false);
    if (!graphOpen || !showFrontmatterPanel) toggleFrontmatterPanel();
  };

  if (!note) return null;
  return (
    <div className="relative">
      <button
        aria-label="Note actions"
        data-testid="note-menu-toggle"
        onClick={() => setMenuOpen((open) => !open)}
        className={buttonClass}
      >
        ⋮
      </button>
      {menuOpen && (
        <>
          <div className="fixed inset-0 z-30" onClick={() => setMenuOpen(false)} />
          <div className="absolute z-30 top-full right-0 min-w-44 py-1 rounded-lg shadow-xl border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-800 text-sm">
            <button
              data-testid="note-metadata"
              className="w-full text-left px-4 py-3"
              onClick={() => void onDetails()}
            >
              Tags and details
            </button>
            <button
              data-testid="note-delete"
              className="w-full text-left px-4 py-3 text-red-500 dark:text-red-400"
              onClick={() => {
                setMenuOpen(false);
                void confirmDeleteNote(note.id);
              }}
            >
              Delete note
            </button>
          </div>
        </>
      )}
    </div>
  );
}
