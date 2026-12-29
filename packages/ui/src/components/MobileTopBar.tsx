import { useStore } from '../store.js';
import { NoteMenu } from './NoteMenu.js';

const BUTTON =
  'w-11 h-11 rounded hover:bg-zinc-100 dark:hover:bg-zinc-800 text-zinc-600 dark:text-zinc-400 text-xl leading-none';

/**
 * Phones only: everything that needs a keyboard or a right click on the desktop. The
 * right end stays free for the sync dot.
 */
export function MobileTopBar() {
  const { setSidebarOpen, setSearchOpen } = useStore();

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
      <NoteMenu buttonClass={BUTTON} />
    </div>
  );
}
