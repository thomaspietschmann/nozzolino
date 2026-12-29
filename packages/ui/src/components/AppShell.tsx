import { useEffect } from 'react';
import { useStore } from '../store.js';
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
import { ConflictsPanel } from './ConflictsPanel.js';
import { HelpOverlay } from './HelpOverlay.js';
import { EmptyState } from './EmptyState.js';
import { TopBar } from './TopBar.js';
import { VaultDialogs } from './VaultDialogs.js';
import { ipc } from '../ipc.js';
import { handleFileChanged } from '../fileEvents.js';

export function AppShell() {
  const {
    activeNoteId,
    activeNoteContent,
    showFrontmatterPanel,
    graphOpen,
    activeConflict,
    showConflictsPanel,
    conflicts,
    notes,
    editorSession,
    removeNoteRecord,
    addConflict,
    removeConflict,
    setSyncStatus,
    toggleSearch,
    setSearchOpen,
    toggleGraph,
    setHelpOpen,
    sidebarOpen,
    setSidebarOpen,
    toggleSidebar,
    createNote,
  } = useStore();

  // Edge-swipe: right-from-edge opens drawer, left swipe closes — mobile only.
  useEdgeSwipe({
    isOpen: sidebarOpen,
    onOpen: () => setSidebarOpen(true),
    onClose: () => setSidebarOpen(false),
  });

  // Subscribe to file watcher events from main process
  useEffect(() => {
    const offChanged = ipc.onFileChanged((event) => void handleFileChanged(event));

    const offDeleted = ipc.onFileDeleted((relativePath) => {
      removeNoteRecord(relativePath);
    });

    const offConflictDetected = ipc.onConflictDetected((record) => {
      addConflict(record);
    });

    const offConflictRemoved = ipc.onConflictRemoved((conflictFilePath) => {
      removeConflict(conflictFilePath);
    });

    return () => {
      offChanged();
      offDeleted();
      offConflictDetected();
      offConflictRemoved();
    };
  }, [removeNoteRecord, addConflict, removeConflict]);

  // Online/offline → sync dot
  useEffect(() => {
    const onOnline = () => setSyncStatus('synced');
    const onOffline = () => setSyncStatus('offline');
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, [setSyncStatus]);

  // Server-mode sync status (M7) pushed from the main process / bridge.
  useEffect(() => {
    return ipc.onSyncStatusChanged((status) => setSyncStatus(status));
  }, [setSyncStatus]);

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
      {activeConflict && <ConflictResolver />}

      {/* Mobile backdrop scrim — tapping it closes the drawer */}
      {sidebarOpen && (
        <div
          className="fixed inset-0 z-30 bg-black/40 md:hidden"
          onClick={() => setSidebarOpen(false)}
          aria-hidden
        />
      )}

      <Sidebar />

      <main className="flex-1 flex flex-col min-w-0 overflow-hidden">
        <TopBar />
        <SaveErrorBanner />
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
                {showFrontmatterPanel && <FrontmatterPanel noteId={activeNoteId} />}
                {showConflictsPanel && <ConflictsPanel />}
              </div>
            )}
          </>
        ) : graphOpen ? (
          <GraphView />
        ) : (
          <EmptyState />
        )}
      </main>
    </div>
  );
}
