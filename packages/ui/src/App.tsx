import { useEffect, useRef, useState } from 'react';
import { ACCENT_PRESETS } from '@notes-app/common';
import { useStore } from './store.js';
import { ipc } from './ipc.js';
import { VaultOpenScreen } from './components/VaultOpenScreen.js';
import { AppShell } from './components/AppShell.js';
import { OpenFileRequest } from './components/OpenFileRequest.js';
import { SyncIndicator } from './components/SyncIndicator.js';
import { NoticeToast } from './components/NoticeToast.js';
import { useFlushOnExit } from './hooks/useFlushOnExit.js';
import { useSyncEvents } from './hooks/useSyncEvents.js';

export function App() {
  const { vaultRoot, vaultOpening, theme, accent, openVault } = useStore();
  const [starting, setStarting] = useState(vaultRoot === null);
  const started = useRef(false);
  useFlushOnExit();
  useSyncEvents();

  // Reopen the last vault, or the one given by Playwright E2E (E2E_VAULT_PATH env var).
  // If that fails, the open screen shows why and offers the other ones.
  useEffect(() => {
    if (started.current || vaultRoot) return;
    started.current = true; // React's StrictMode runs effects twice
    const start = async () => {
      const path = window.electronAPI?.e2eVaultPath ?? (await ipc.getRecentVaults())?.[0]?.path;
      if (path) await openVault(path);
    };
    start().catch(console.error).finally(() => setStarting(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- mount-only auto-open
  }, []);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', theme === 'dark');
  }, [theme]);

  useEffect(() => {
    const preset = ACCENT_PRESETS.find((p) => p.key === accent);
    if (preset) {
      const hex = preset.value;
      const r = parseInt(hex.slice(1, 3), 16);
      const g = parseInt(hex.slice(3, 5), 16);
      const b = parseInt(hex.slice(5, 7), 16);
      document.documentElement.style.setProperty('--accent', `${r} ${g} ${b}`);
    }
  }, [accent]);

  let screen = vaultRoot ? <AppShell /> : <VaultOpenScreen />;
  if (starting || vaultOpening) {
    screen = <div data-testid="vault-loading" className="h-screen bg-white dark:bg-zinc-950" />;
  }

  return (
    <>
      {screen}
      {/* Only after the start: opening the last vault and the one of a file must not overlap. */}
      {!starting && <OpenFileRequest />}
      <SyncIndicator />
      <NoticeToast />
    </>
  );
}
