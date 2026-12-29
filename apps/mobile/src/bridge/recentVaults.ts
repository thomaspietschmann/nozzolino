/** Vault folders opened on this device, newest first. */
export interface RecentVault {
  /** SAF tree URI. */
  path: string;
  name: string;
  lastOpened: string;
}

const KEY = 'notes-app:recentVaults';
const MAX_RECENT = 10;

export function readRecentVaults(): RecentVault[] {
  try {
    const list: unknown = JSON.parse(localStorage.getItem(KEY) ?? '[]');
    return Array.isArray(list) ? (list as RecentVault[]) : [];
  } catch {
    return [];
  }
}

/** Puts a vault that was opened successfully at the top of the list. */
export function rememberVault(uri: string): void {
  const entry = { path: uri, name: folderName(uri), lastOpened: new Date().toISOString() };
  const others = readRecentVaults().filter((v) => v.path !== uri);
  try {
    localStorage.setItem(KEY, JSON.stringify([entry, ...others].slice(0, MAX_RECENT)));
  } catch {
    // Not remembered; the native side still knows the current folder.
  }
}

/** "content://…/tree/primary%3ADocuments%2FNotes" → "Notes" */
function folderName(uri: string): string {
  try {
    return decodeURIComponent(uri).split(/[/:]/).filter(Boolean).pop() ?? uri;
  } catch {
    return uri;
  }
}
