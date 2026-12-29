import { useEffect } from 'react';
import { useStore } from '../store.js';
import { useEdgeSwipe } from '../hooks/useEdgeSwipe.js';
import { Sidebar } from './Sidebar.js';
import { NoteHeader } from './NoteHeader.js';
import { NoteEditor } from './NoteEditor.js';
import { FrontmatterPanel } from './FrontmatterPanel.js';
import { GraphView } from './GraphView.js';
import { WikilinkPeek } from './WikilinkPeek.js';
import { CommandPalette } from './CommandPalette.js';
import { ConflictBanner } from './ConflictBanner.js';
import { SaveErrorBanner } from './SaveErrorBanner.js';
import { ConflictResolver } from './ConflictResolver.js';
import { MobileTopBar } from './MobileTopBar.js';
import { PullToSync } from './PullToSync.js';
import { HelpOverlay } from './HelpOverlay.js';
import { MOD } from '../help/shortcuts.js';

export function AppShell() {
  const {
    activeNoteId,
    activeNoteContent,
    showFrontmatterPanel,
    graphOpen,
    activeConflict,
    conflicts,
    notes,
    editorSession,
    toggleSearch,
    setSearchOpen,
    toggleGraph,
    toggleHelp,
    setHelpOpen,
    createNote,
    toggleFrontmatterPanel,
    sidebarOpen,
    setSidebarOpen,
  } = useStore();

  // Edge-swipe: right-from-edge opens drawer, left swipe closes — mobile only.
  useEdgeSwipe({
    isOpen: sidebarOpen,
    onOpen: () => setSidebarOpen(true),
    onClose: () => setSidebarOpen(false),
  });

  // Global keyboard shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'k') {
        e.preventDefault();
        toggleSearch();
      }
      if ((e.ctrlKey || e.metaKey) && e.key === 'g') {
        e.preventDefault();
        toggleGraph();
      }
      if (e.key === 'Escape') {
        setSearchOpen(false);
        setHelpOpen(false);
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [toggleSearch, setSearchOpen, toggleGraph, setHelpOpen]);

  // Derive the active note's conflict record (if any)
  const activeNote = notes.find((n) => n.id === activeNoteId);
  const activeNoteConflict = activeNote
    ? conflicts.find((c) => c.notePath === activeNote.path) ?? null
    : null;

  return (
    <div className="flex h-screen bg-white dark:bg-zinc-950 text-zinc-900 dark:text-zinc-100 overflow-hidden">
      <WikilinkPeek />
      <CommandPalette />
      <HelpOverlay />
      <PullToSync />

      {/* Mobile backdrop scrim — tapping it closes the drawer */}
      {sidebarOpen && (
        <div
          className="fixed inset-0 z-30 bg-black/40 md:hidden"
          onClick={() => setSidebarOpen(false)}
          aria-hidden
        />
      )}

      <Sidebar />

      <main className="relative flex-1 flex flex-col min-w-0 overflow-hidden">
        <MobileTopBar />
        <SaveErrorBanner />
        {/* Covers only the note area: the sidebar and other notes stay usable. */}
        {activeConflict && (
          <ConflictResolver key={activeConflict.conflictFilePath} conflict={activeConflict} />
        )}
        {activeNoteId && activeNoteContent !== null ? (
          <>
            <NoteHeader noteId={activeNoteId} />
            {activeNoteConflict && <ConflictBanner conflict={activeNoteConflict} />}
            {graphOpen ? (
              <GraphView />
            ) : (
              <div className="flex flex-1 overflow-hidden">
                <div className="flex-1 overflow-y-auto">
                  <NoteEditor key={editorSession} content={activeNoteContent} noteId={activeNoteId} />
                </div>
                {showFrontmatterPanel && (
                  <>
                    {/* A phone has no room for a column: show the panel as a drawer. */}
                    <div
                      className="fixed inset-0 z-20 bg-black/40 md:hidden"
                      data-testid="metadata-scrim"
                      onClick={toggleFrontmatterPanel}
                    />
                    <div className="fixed top-12 bottom-0 right-0 z-20 flex md:static md:shrink-0">
                      <FrontmatterPanel noteId={activeNoteId} />
                    </div>
                  </>
                )}
              </div>
            )}
          </>
        ) : graphOpen ? (
          <GraphView />
        ) : (
          <EmptyState
            onNewNote={() => createNote('Untitled')}
            onPalette={toggleSearch}
            onGraph={toggleGraph}
            onHelp={toggleHelp}
          />
        )}
      </main>
    </div>
  );
}

function EmptyState({ onNewNote, onPalette, onGraph, onHelp }: {
  onNewNote: () => void;
  onPalette: () => void;
  onGraph: () => void;
  onHelp: () => void;
}) {
  return (
    <div className="flex-1 flex flex-col items-center justify-center px-8 py-16 text-center select-none">
      {/* Logo / icon */}
      <div className="w-16 h-16 mb-6 rounded-2xl bg-zinc-100 dark:bg-zinc-800 flex items-center justify-center text-3xl shadow-inner">
        📝
      </div>

      <h1 className="text-xl font-semibold text-zinc-800 dark:text-zinc-200 mb-1">
        Welcome to notes-app
      </h1>
      <p className="text-sm text-zinc-500 dark:text-zinc-400 mb-8 max-w-sm">
        Plain Markdown files. No lock-in. Syncs with Syncthing.
      </p>

      {/* Quick actions */}
      <div className="flex flex-wrap gap-3 justify-center mb-10">
        <button
          onClick={onNewNote}
          className="flex items-center gap-2 px-4 py-2 rounded-lg bg-accent text-white text-sm font-medium hover:opacity-90 transition-opacity shadow"
        >
          <span className="text-base leading-none">＋</span>
          New note
        </button>
        <button
          onClick={onPalette}
          className="flex items-center gap-2 px-4 py-2 rounded-lg border border-zinc-300 dark:border-zinc-700 text-zinc-700 dark:text-zinc-300 text-sm hover:bg-zinc-100 dark:hover:bg-zinc-800 transition-colors"
        >
          <span>🔍</span>
          Search
          <kbd className="ml-1 text-xs text-zinc-400 dark:text-zinc-600 border border-zinc-300 dark:border-zinc-700 rounded px-1">{MOD}K</kbd>
        </button>
        <button
          onClick={onGraph}
          className="flex items-center gap-2 px-4 py-2 rounded-lg border border-zinc-300 dark:border-zinc-700 text-zinc-700 dark:text-zinc-300 text-sm hover:bg-zinc-100 dark:hover:bg-zinc-800 transition-colors"
        >
          <span>🕸</span>
          Graph
          <kbd className="ml-1 text-xs text-zinc-400 dark:text-zinc-600 border border-zinc-300 dark:border-zinc-700 rounded px-1">{MOD}G</kbd>
        </button>
      </div>

      {/* Feature highlights */}
      <div className="grid grid-cols-2 sm:grid-cols-3 gap-4 max-w-lg text-left mb-8">
        {[
          { icon: '[[', label: 'Wikilinks', desc: 'Type [[ to link notes' },
          { icon: '🏷', label: 'Tags', desc: 'Frontmatter tags + filter' },
          { icon: '#', label: 'Markdown', desc: 'Full Markdown with autoformat' },
          { icon: '🔄', label: 'Sync', desc: 'Conflict-safe Syncthing sync' },
          { icon: '🌙', label: 'Themes', desc: 'Dark & light mode + accent' },
          { icon: '🔍', label: 'Full-text search', desc: 'Instant across all notes' },
        ].map((f) => (
          <div key={f.label} className="p-3 rounded-lg bg-zinc-50 dark:bg-zinc-800/60 border border-zinc-200 dark:border-zinc-700/60">
            <div className="text-lg mb-1 font-mono text-accent">{f.icon}</div>
            <div className="text-xs font-medium text-zinc-800 dark:text-zinc-200">{f.label}</div>
            <div className="text-xs text-zinc-400 dark:text-zinc-500 mt-0.5">{f.desc}</div>
          </div>
        ))}
      </div>

      {/* Hint */}
      <button
        onClick={onHelp}
        className="text-xs text-zinc-400 dark:text-zinc-500 hover:text-zinc-600 dark:hover:text-zinc-300 transition-colors flex items-center gap-1"
      >
        Click <strong>⌨</strong> in the sidebar to see all keyboard shortcuts
      </button>
    </div>
  );
}
