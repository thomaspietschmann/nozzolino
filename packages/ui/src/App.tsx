import { useEffect } from 'react';
import { ACCENT_PRESETS } from '@notes-app/common';
import { useStore } from './store.js';
import { VaultOpenScreen } from './components/VaultOpenScreen.js';
import { AppShell } from './components/AppShell.js';
import { SyncIndicator } from './components/SyncIndicator.js';
import { NoticeToast } from './components/NoticeToast.js';
import { useFlushOnExit } from './hooks/useFlushOnExit.js';
import { useSyncEvents } from './hooks/useSyncEvents.js';

export function App() {
  const { vaultRoot, theme, accent, openVault } = useStore();
  useFlushOnExit();
  useSyncEvents();

  // Auto-open vault when running under Playwright E2E (E2E_VAULT_PATH env var)
  // Run only on mount — intentional empty dep array (auto-open E2E vault)
  useEffect(() => {
    const e2ePath = window.electronAPI?.e2eVaultPath;
    if (e2ePath && !vaultRoot) void openVault(e2ePath);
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

  return (
    <>
      {vaultRoot ? <AppShell /> : <VaultOpenScreen />}
      <SyncIndicator />
      <NoticeToast />
    </>
  );
}
