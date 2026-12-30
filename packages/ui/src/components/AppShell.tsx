import { useEffect } from 'react';
import { useStore } from '../store.js';
import { edgeSwipeBack, useBack } from '../back.js';
import { useEdgeSwipe } from '../hooks/useEdgeSwipe.js';
import { Sidebar } from './Sidebar.js';
import { NoteHeader } from './NoteHeader.js';
import { NoteEditor } from './NoteEditor.js';
import { FrontmatterPanel } from './FrontmatterPanel.js';
import { GraphView } from './GraphView.js';
import { AddRelationshipDialog } from './AddRelationshipDialog.js';
import { WikilinkPeek } from './WikilinkPeek.js';
import { CommandPalette } from './CommandPalette.js';
import { ConflictBanner } from './ConflictBanner.js';
import { SaveErrorBanner } from './SaveErrorBanner.js';
import { ConflictResolver } from './ConflictResolver.js';
import { PullToSync } from './PullToSync.js';
import { HelpOverlay } from './HelpOverlay.js';
import { EmptyState } from './EmptyState.js';
import { TopBar } from './TopBar.js';
import { VaultDialogs } from './VaultDialogs.js';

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
    setHelpOpen,
    toggleFrontmatterPanel,
    sidebarOpen,
    setSidebarOpen,
    setGraphOpen,
    toggleSidebar,
    createNote,
  } = useStore();

  // Edge-swipe: right-from-edge opens drawer, left swipe closes — mobile only.
  useEdgeSwipe({
    isOpen: sidebarOpen,
    onOpen: () => {
      if (!edgeSwipeBack()) setSidebarOpen(true);
    },
    onClose: () => setSidebarOpen(false),
  });

  useBack(graphOpen, () => void setGraphOpen(false), { isView: true });
  useBack(sidebarOpen, () => setSidebarOpen(false));
  useBack(showFrontmatterPanel && !graphOpen && activeNoteId !== null, toggleFrontmatterPanel);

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
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key === 'n') {
        e.preventDefault();
        void createNote();
      }
      // The physical key too: many layouts have the backslash behind AltGr.
      if ((e.ctrlKey || e.metaKey) && (e.key === '\\' || e.code === 'Backslash')) {
        e.preventDefault();
        toggleSidebar();
      }
      if (e.key === 'Escape') {
        setSearchOpen(false);
        setHelpOpen(false);
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [toggleSearch, setSearchOpen, toggleGraph, setHelpOpen, toggleSidebar, createNote]);

  // Derive the active note's conflict record (if any)
  const activeNote = notes.find((n) => n.id === activeNoteId);
  const activeNoteConflict = activeNote
    ? conflicts.find((c) => c.notePath === activeNote.path) ?? null
    : null;

  return (
    <div className="flex h-screen bg-white dark:bg-zinc-950 text-zinc-900 dark:text-zinc-100 overflow-hidden">
      <WikilinkPeek />
      <CommandPalette />
      <AddRelationshipDialog />
      <HelpOverlay />
      <VaultDialogs />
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
        <TopBar />
        <SaveErrorBanner />
        {/* Covers only the note area: the sidebar and other notes stay usable. */}
        {activeConflict && (
          <ConflictResolver key={activeConflict.conflictFilePath} conflict={activeConflict} />
        )}
        {activeNoteId && activeNoteContent !== null && (
          <>
            {/* Per note, so that a new note starts with its own title selected. */}
            <NoteHeader key={activeNoteId} noteId={activeNoteId} />
            {activeNoteConflict && <ConflictBanner conflict={activeNoteConflict} />}
          </>
        )}
        {/* One place for the graph: opening a note from it must not remount it. */}
        {graphOpen ? (
          <GraphView />
        ) : activeNoteId && activeNoteContent !== null ? (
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
        ) : (
          <EmptyState />
        )}
      </main>
    </div>
  );
}
