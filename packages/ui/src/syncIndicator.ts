import type { SyncStatus } from '@notes-app/common';
import type { AppState } from './store.js';

/**
 * The dot has the four states of the requirements. 'unmanaged' is none of them: another
 * program or nothing at all syncs the vault, and the app must not claim to know the state.
 */
export type DotState = SyncStatus | 'unmanaged';

export interface SyncIndicatorState {
  dot: DotState;
  title: string;
  detail: string | null;
}

type Input = Pick<
  AppState,
  | 'vaultRoot'
  | 'syncMode'
  | 'syncStatus'
  | 'syncDetail'
  | 'online'
  | 'conflicts'
  | 'saveError'
  | 'isDirty'
>;

/** Combines everything that is known about sync into what the dot shows. */
export function syncIndicator(s: Input): SyncIndicatorState {
  if (!s.vaultRoot) return { dot: 'unmanaged', title: 'No vault open', detail: null };
  // Problems on this device come first; they exist in every mode.
  if (s.saveError) {
    return { dot: 'error', title: 'Changes could not be saved', detail: s.saveError };
  }
  const serverError = s.syncMode === 'server' && s.syncStatus === 'error' ? s.syncDetail : null;
  if (s.conflicts.length > 0) {
    const count = s.conflicts.length;
    return {
      dot: 'error',
      title: count === 1 ? '1 conflict to review' : `${count} conflicts to review`,
      detail: serverError,
    };
  }
  if (s.syncMode === null) return { dot: 'unmanaged', title: 'Loading…', detail: null };
  if (s.syncMode === 'none') {
    return { dot: 'unmanaged', title: 'Sync is off', detail: 'Notes stay on this device.' };
  }
  if (!s.online) {
    return {
      dot: 'offline',
      title: 'No network connection',
      detail: 'Changes are saved on this device and synced later.',
    };
  }
  if (s.syncMode === 'syncthing') {
    return {
      dot: 'unmanaged',
      title: 'Synced by Syncthing',
      detail:
        'Syncthing runs outside of this app, so its progress is not visible here. ' +
        'Open Syncthing to check it. No conflicts were found.',
    };
  }
  if (s.syncStatus === 'error') {
    return { dot: 'error', title: 'Sync error', detail: s.syncDetail };
  }
  if (s.syncStatus === 'offline') {
    return { dot: 'offline', title: 'No network connection', detail: s.syncDetail };
  }
  if (s.syncStatus === 'syncing' || s.isDirty) {
    return { dot: 'syncing', title: 'Syncing…', detail: null };
  }
  return { dot: 'synced', title: 'Synced', detail: null };
}
