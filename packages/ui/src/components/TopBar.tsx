import type { CSSProperties, MouseEvent } from 'react';
import { useStore } from '../store.js';
import { MOD } from '../help/shortcuts.js';
import { SyncDot } from './Sidebar.js';

const isMacOS = typeof window !== 'undefined' && window.electronAPI?.platform === 'darwin';
const region = (value: 'drag' | 'no-drag') =>
  isMacOS ? ({ WebkitAppRegion: value } as CSSProperties) : undefined;

const BUTTON =
  'p-2 md:p-1.5 rounded hover:bg-zinc-100 dark:hover:bg-zinc-800 text-zinc-500 dark:text-zinc-400 leading-none';

/** Keeps the cursor in the editor. */
const keepFocus = (e: MouseEvent) => e.preventDefault();

/** Always visible, so that the sidebar can be hidden while writing. */
export function TopBar() {
  const { sidebarOpen, toggleSidebar, syncStatus, toggleConflictsPanel, toggleSearch } = useStore();
  const { activeNoteId, graphOpen, toggleGraph } = useStore();
  return (
    <div
      className={`flex items-center gap-1 h-12 md:h-9 shrink-0 px-2 ${
        // Room for the traffic lights, which are above the sidebar while that is open.
        isMacOS && !sidebarOpen ? 'md:pl-20' : ''
      }`}
      style={region('drag')}
    >
      <button
        aria-label={sidebarOpen ? 'Hide sidebar' : 'Open sidebar'}
        title={`${sidebarOpen ? 'Hide' : 'Show'} sidebar (${MOD}+\\)`}
        data-testid="sidebar-toggle"
        onMouseDown={keepFocus}
        onClick={toggleSidebar}
        className={`${BUTTON} text-xl md:text-base`}
        style={region('no-drag')}
      >
        ☰
      </button>
      {/* The sidebar has its own dot. */}
      {!sidebarOpen && (
        <span className="flex p-1" style={region('no-drag')}>
          <SyncDot status={syncStatus} onClick={toggleConflictsPanel} />
        </span>
      )}
      <span className="flex-1" />
      <button
        aria-label="Search"
        title={`Search (${MOD}+K)`}
        onClick={toggleSearch}
        className={BUTTON}
        style={region('no-drag')}
      >
        🔍
      </button>
      {/* With a note open, the note header has this button. */}
      {!activeNoteId && (
        <button
          aria-label="Graph"
          title={`${graphOpen ? 'Hide' : 'Show'} graph (${MOD}+G)`}
          onClick={() => void toggleGraph()}
          className={BUTTON}
          style={region('no-drag')}
        >
          ⬡
        </button>
      )}
    </div>
  );
}
