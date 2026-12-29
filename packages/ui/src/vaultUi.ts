import { create } from 'zustand';
import type { NoteRecord } from '@notes-app/common';
import { useStore } from './store.js';
import { ipc } from './ipc.js';

export type VaultDialog =
  | { kind: 'switchVault' }
  | { kind: 'moveNote'; noteId: string }
  | { kind: 'newFolder'; parent: string };

interface VaultUiState {
  /** Folders without files. All others follow from the note paths, see allFolders. */
  emptyFolders: string[];
  dialog: VaultDialog | null;
  openDialog: (dialog: VaultDialog) => void;
  closeDialog: () => void;
  refreshFolders: () => Promise<void>;
  createFolder: (parent: string, name: string) => Promise<string>;
}

/** State of the folder and vault dialogs. The notes themselves are in useStore. */
export const useVaultUi = create<VaultUiState>((set) => ({
  emptyFolders: [],
  dialog: null,
  openDialog: (dialog) => set({ dialog }),
  closeDialog: () => set({ dialog: null }),

  async refreshFolders() {
    const { vaultRoot } = useStore.getState();
    try {
      const emptyFolders = (await ipc.listEmptyFolders()) ?? [];
      if (useStore.getState().vaultRoot === vaultRoot) set({ emptyFolders });
    } catch {
      // The folders of the notes are still shown.
    }
  },

  async createFolder(parent, name) {
    const path = await ipc.createFolder(parent, name);
    set((s) => ({ emptyFolders: [...new Set([...s.emptyFolders, path])] }));
    return path;
  },
}));

let shownRoot: string | null = null;
useStore.subscribe(({ vaultRoot }) => {
  // Null while a vault is being opened. If that fails, the dialog stays to show why.
  if (vaultRoot === null || vaultRoot === shownRoot) return;
  shownRoot = vaultRoot;
  useVaultUi.setState({ emptyFolders: [], dialog: null });
});

/** Every folder of the vault, parents before their children. */
export function allFolders(notes: NoteRecord[], emptyFolders: string[]): string[] {
  const folders = new Set<string>();
  const add = (path: string) => {
    for (let end = path.indexOf('/'); end !== -1; end = path.indexOf('/', end + 1)) {
      folders.add(path.slice(0, end));
    }
  };
  for (const note of notes) add(note.path);
  for (const folder of emptyFolders) add(`${folder}/`);
  return [...folders].sort((a, b) => a.localeCompare(b));
}

/** Folder name of a vault path or of an Android folder URI ("…/tree/primary%3ANotes"). */
export function vaultName(root: string): string {
  let path = root;
  try {
    if (root.startsWith('content:')) path = decodeURIComponent(root);
  } catch {
    // Not encoded.
  }
  return path.split(/[\\/:]/).filter(Boolean).pop() ?? root;
}
