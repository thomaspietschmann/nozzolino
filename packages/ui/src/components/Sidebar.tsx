import React, { useState } from 'react';
import { useStore } from '../store.js';
import type { SyncStatus } from '@notes-app/common';
import { SidebarNotes, useSidebarView } from './SidebarNotes.js';
import { useVaultUi, vaultName } from '../vaultUi.js';
import { SyncSettings } from './SyncSettings.js';
import { ImportDialog } from './ImportDialog.js';
import { ACCENT_PRESETS } from '@notes-app/common';

// On macOS with titleBarStyle:'hiddenInset' the traffic lights (≈76px wide) sit
// at the top-left of the window and overlap the sidebar header unless we offset.
const isMacOS = typeof window !== 'undefined' && window.electronAPI?.platform === 'darwin';

export function Sidebar() {
  const { notes, vaultRoot, createNote, theme, accent, setTheme, setAccent, syncStatus, toggleConflictsPanel, toggleHelp, exportVault, sidebarOpen, setSidebarOpen } =
    useStore();
  const openDialog = useVaultUi((s) => s.openDialog);
  const [showSettings, setShowSettings] = useState(false);
  const [showImport, setShowImport] = useState(false);
  const [viewMode, toggleViewMode] = useSidebarView();

  return (
    <aside className={
      // Mobile: fixed off-canvas drawer (z-40, full height, slides in/out).
      // ≥md: static flex child that slides in next to the note.
      // Invisible when closed, so that Tab does not reach it.
      'fixed inset-y-0 left-0 z-40 w-72 max-w-[80vw] transform transition-[transform,margin,visibility] duration-200 ease-out'
      + (sidebarOpen ? ' translate-x-0 md:ml-0' : ' -translate-x-full invisible md:-ml-60')
      + ' md:static md:z-auto md:w-60 md:max-w-none md:translate-x-0'
      + ' shrink-0 flex flex-col bg-zinc-50 dark:bg-zinc-900 border-r border-zinc-200 dark:border-zinc-800 select-none'
    } aria-label="Sidebar" data-open={sidebarOpen ? 'true' : 'false'} onClick={(e) => e.stopPropagation()}>
      {/* Mobile: close button in the header area */}
      <button
        className="absolute top-3 right-3 p-1 rounded text-zinc-400 dark:text-zinc-500 hover:text-zinc-700 dark:hover:text-zinc-200 md:hidden"
        aria-label="Close sidebar"
        onClick={() => setSidebarOpen(false)}
      >
        ✕
      </button>
      {/* macOS: thin drag strip at the top — gives traffic lights a clean home */}
      {isMacOS && (
        <div
          className="h-8 shrink-0 border-b border-zinc-200 dark:border-zinc-800"
          style={{ WebkitAppRegion: 'drag' } as React.CSSProperties}
        />
      )}
      {/* Header */}
      <div className="flex items-center justify-between px-3 py-3 border-b border-zinc-200 dark:border-zinc-800">
        <div className="flex items-center gap-2 min-w-0">
          <SyncDot status={syncStatus} onClick={toggleConflictsPanel} />
          <button
            title="Switch vault"
            onClick={() => openDialog({ kind: 'switchVault' })}
            className="font-medium text-zinc-800 dark:text-zinc-200 text-sm truncate hover:underline"
          >
            {vaultRoot ? vaultName(vaultRoot) : ''}
          </button>
        </div>
        <div className="flex items-center gap-1">
          <button
            title="New note"
            onClick={() => void createNote()}
            className="p-1.5 rounded hover:bg-zinc-100 dark:hover:bg-zinc-800 text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-white transition-colors text-lg leading-none"
          >
            +
          </button>
          <button
            title={viewMode === 'alpha' ? 'Switch to by month' : 'Switch to A–Z'}
            onClick={toggleViewMode}
            className="p-1.5 rounded hover:bg-zinc-100 dark:hover:bg-zinc-800 text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-white transition-colors text-sm leading-none"
          >
            {viewMode === 'alpha' ? '📅' : 'A–Z'}
          </button>
          <button
            title="Keyboard shortcuts"
            onClick={toggleHelp}
            className="p-1.5 rounded hover:bg-zinc-100 dark:hover:bg-zinc-800 text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-white transition-colors text-sm leading-none"
          >
            ⌨
          </button>
          <button
            title="Settings"
            onClick={() => setShowSettings((v) => !v)}
            className="p-1.5 rounded hover:bg-zinc-100 dark:hover:bg-zinc-800 text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-white transition-colors text-sm leading-none"
          >
            ⚙
          </button>
        </div>
      </div>

      <SidebarNotes notes={notes} view={viewMode} />

      {/* Settings panel */}
      {showSettings && (
        <div className="border-t border-zinc-200 dark:border-zinc-800 p-3 space-y-3">
          <div>
            <p className="text-xs text-zinc-400 dark:text-zinc-500 mb-2">Theme</p>
            <div className="flex gap-2">
              <button
                onClick={() => setTheme('dark')}
                className={`flex-1 text-xs py-1 rounded border transition-colors ${
                  theme === 'dark'
                    ? 'border-accent bg-accent/20 text-white'
                    : 'border-zinc-300 dark:border-zinc-700 text-zinc-500 dark:text-zinc-400 hover:border-zinc-400 dark:hover:border-zinc-500'
                }`}
              >
                Dark
              </button>
              <button
                onClick={() => setTheme('light')}
                className={`flex-1 text-xs py-1 rounded border transition-colors ${
                  theme === 'light'
                    ? 'border-accent bg-accent/20 text-white'
                    : 'border-zinc-300 dark:border-zinc-700 text-zinc-500 dark:text-zinc-400 hover:border-zinc-400 dark:hover:border-zinc-500'
                }`}
              >
                Light
              </button>
            </div>
          </div>

          <div>
            <p className="text-xs text-zinc-400 dark:text-zinc-500 mb-2">Accent</p>
            <div className="flex gap-1.5 flex-wrap">
              {ACCENT_PRESETS.map((p) => (
                <button
                  key={p.key}
                  title={p.name}
                  onClick={() => setAccent(p.key)}
                  className={`w-6 h-6 rounded-full border-2 transition-all ${
                    accent === p.key ? 'border-white scale-110' : 'border-transparent'
                  }`}
                  style={{ backgroundColor: p.value }}
                />
              ))}
            </div>
          </div>

          <SyncSettings />

          <div className="space-y-1.5">
            <button
              onClick={() => void exportVault()}
              className="w-full text-xs py-1.5 rounded border border-zinc-300 dark:border-zinc-700 text-zinc-500 dark:text-zinc-400 hover:border-zinc-400 dark:hover:border-zinc-500 hover:text-zinc-700 dark:hover:text-zinc-200 transition-colors"
            >
              ↓ Export vault to ZIP…
            </button>
            <button
              data-testid="import-anytype-button"
              onClick={() => setShowImport(true)}
              className="w-full text-xs py-1.5 rounded border border-zinc-300 dark:border-zinc-700 text-zinc-500 dark:text-zinc-400 hover:border-zinc-400 dark:hover:border-zinc-500 hover:text-zinc-700 dark:hover:text-zinc-200 transition-colors"
            >
              ↑ Import from Anytype…
            </button>
          </div>
        </div>
      )}

      {showImport && <ImportDialog onClose={() => setShowImport(false)} />}
    </aside>
  );
}

export function SyncDot({ status, onClick }: { status: SyncStatus; onClick?: () => void }) {
  // ADR-0009 4-state spec:
  //   synced  → solid green
  //   syncing → solid yellow (no pulse; pulse would look like an error)
  //   error   → solid red
  //   offline → hollow red ring
  const label: Record<SyncStatus, string> = {
    synced: 'Synced',
    syncing: 'Syncing…',
    error: 'Conflict detected — click to review',
    offline: 'Offline',
  };

  if (status === 'offline') {
    return (
      <button
        type="button"
        onClick={onClick}
        title={label.offline}
        className="w-2.5 h-2.5 rounded-full shrink-0 border-2 border-red-500 bg-transparent cursor-pointer"
      />
    );
  }

  const solidColor: Record<SyncStatus, string> = {
    synced: 'bg-emerald-500',
    syncing: 'bg-amber-400',
    error: 'bg-red-500',
    offline: '',
  };

  return (
    <button
      type="button"
      onClick={onClick}
      title={label[status]}
      className={`w-2 h-2 rounded-full shrink-0 cursor-pointer ${solidColor[status]}`}
    />
  );
}
