import type { CSSProperties, MouseEvent } from 'react';
import { useStore } from '../store.js';
import { MOD } from '../help/shortcuts.js';
import { NoteMenu } from './NoteMenu.js';

const isMacOS = typeof window !== 'undefined' && window.electronAPI?.platform === 'darwin';
const region = (value: 'drag' | 'no-drag') =>
  isMacOS ? ({ WebkitAppRegion: value } as CSSProperties) : undefined;

// Large enough for a finger on a phone.
const BUTTON =
  'w-11 h-11 md:w-auto md:h-auto md:p-1.5 rounded-sm hover:bg-zinc-100 dark:hover:bg-zinc-800 text-zinc-500 dark:text-zinc-400 leading-none';

/** Keeps the cursor in the editor. */
const keepFocus = (e: MouseEvent) => e.preventDefault();

/**
 * Always visible, so that the sidebar can be hidden while writing. The right end stays
 * free for the sync dot.
 */
export function TopBar() {
  const { sidebarOpen, toggleSidebar, toggleSearch } = useStore();
  const { activeNoteId, graphOpen, toggleGraph } = useStore();
  return (
    <div
      className={`flex items-center gap-1 h-12 md:h-9 shrink-0 pl-1 md:pl-2 pr-12 md:pr-9 ${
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
      <span className="flex-1" />
      <button
        aria-label="Search"
        data-testid="palette-toggle"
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
          aria-label="Graph view"
          title={`${graphOpen ? 'Hide' : 'Show'} graph (${MOD}+G)`}
          onClick={() => void toggleGraph()}
          className={BUTTON}
          style={region('no-drag')}
        >
          ⬡
        </button>
      )}
      <div style={region('no-drag')}>
        <NoteMenu buttonClass={BUTTON} />
      </div>
    </div>
  );
}
