import { useState } from 'react';
import { useStore } from '../store.js';

const BUTTON =
  'w-11 h-11 rounded hover:bg-zinc-100 dark:hover:bg-zinc-800 text-zinc-600 dark:text-zinc-400 text-xl leading-none';

/**
 * Phones only: everything that needs a keyboard or a right click on the desktop. The
 * right end stays free for the sync dot.
 */
export function MobileTopBar() {
  const { activeNoteId, notes, setSidebarOpen, setSearchOpen, deleteNote } = useStore();
  const [menuOpen, setMenuOpen] = useState(false);
  const note = notes.find((n) => n.id === activeNoteId);

  const onDetails = async () => {
    setMenuOpen(false);
    const { graphOpen, showFrontmatterPanel, setGraphOpen, toggleFrontmatterPanel } =
      useStore.getState();
    // The panel belongs to the editor view, which the graph hides.
    if (graphOpen) await setGraphOpen(false);
    if (!graphOpen || !showFrontmatterPanel) toggleFrontmatterPanel();
  };

  const onDelete = async () => {
    setMenuOpen(false);
    if (!note || !window.confirm(`Delete “${note.title}”?`)) return;
    try {
      await deleteNote(note.id);
    } catch (err) {
      useStore.getState().setNotice({ text: `Could not delete: ${String(err)}`, isError: true });
    }
  };

  return (
    <div className="md:hidden relative flex items-center h-12 shrink-0 pl-1 pr-12 border-b border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950">
      <button
        aria-label="Open sidebar"
        data-testid="sidebar-toggle"
        onClick={() => setSidebarOpen(true)}
        className={BUTTON}
      >
        ☰
      </button>
      <div className="flex-1" />
      <button
        aria-label="Search"
        data-testid="palette-toggle"
        onClick={() => setSearchOpen(true)}
        className={BUTTON}
      >
        🔍
      </button>
      {note && (
        <button
          aria-label="Note actions"
          data-testid="note-menu-toggle"
          onClick={() => setMenuOpen((open) => !open)}
          className={BUTTON}
        >
          ⋮
        </button>
      )}
      {note && menuOpen && (
        <>
          <div className="fixed inset-0 z-20" onClick={() => setMenuOpen(false)} />
          <div className="absolute z-20 top-11 right-12 min-w-44 py-1 rounded-lg shadow-xl border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-800 text-sm">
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
              onClick={() => void onDelete()}
            >
              Delete note
            </button>
          </div>
        </>
      )}
    </div>
  );
}
