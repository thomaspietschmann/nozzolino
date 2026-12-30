import { useEffect, useState } from 'react';
import { posixDirname } from '@notes-app/common';
import { useStore, errorMessage } from '../store.js';
import { allFolders, useVaultUi } from '../vaultUi.js';
import { Dialog, PRIMARY_BUTTON, SECONDARY_BUTTON } from './Dialog.js';
import { VaultOpenScreen } from './VaultOpenScreen.js';

/** Dialogs for vaults and folders, opened through useVaultUi. */
export function VaultDialogs() {
  const { dialog, closeDialog } = useVaultUi();
  if (dialog?.kind === 'switchVault') {
    return (
      <div className="fixed inset-0 z-50">
        <VaultOpenScreen
          onClose={() => {
            useStore.setState({ vaultError: null });
            closeDialog();
          }}
        />
      </div>
    );
  }
  if (dialog?.kind === 'moveNote') return <MoveNoteDialog noteId={dialog.noteId} />;
  if (dialog?.kind === 'newFolder') return <NewFolderDialog parent={dialog.parent} />;
  return null;
}

function ErrorText({ error }: { error: string | null }) {
  if (!error) return null;
  return <p role="alert" className="text-xs text-rose-500">{error}</p>;
}

function MoveNoteDialog({ noteId }: { noteId: string }) {
  const { notes, moveNote } = useStore();
  const { emptyFolders, refreshFolders, closeDialog, createFolder } = useVaultUi();
  const [newFolder, setNewFolder] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => void refreshFolders(), [refreshFolders]);

  const note = notes.find((n) => n.id === noteId);
  if (!note) return null;
  const dir = posixDirname(note.path);
  const current = dir === '.' ? '' : dir;

  const move = async (getTarget: () => string | Promise<string>) => {
    setBusy(true);
    setError(null);
    try {
      await moveNote(noteId, await getTarget());
      closeDialog();
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  };

  return (
    <Dialog title={`Move "${note.title}" to…`} onClose={closeDialog}>
      <div className="overflow-y-auto min-h-0 -mx-1">
        {['', ...allFolders(notes, emptyFolders)].map((folder) => (
          <button
            key={folder}
            data-testid="move-target"
            disabled={busy || folder === current}
            onClick={() => void move(() => folder)}
            className="w-full text-left px-2 py-1.5 rounded-sm truncate hover:bg-zinc-100 dark:hover:bg-zinc-800 disabled:opacity-40"
          >
            {folder || 'Vault root'}
          </button>
        ))}
      </div>
      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (newFolder.trim()) void move(() => createFolder('', newFolder));
        }}
      >
        <input
          value={newFolder}
          onChange={(e) => setNewFolder(e.target.value)}
          placeholder="New folder…"
          className="flex-1 min-w-0 px-2 py-1.5 rounded-sm bg-zinc-200 dark:bg-zinc-800 outline-hidden focus:ring-1 ring-accent"
        />
        <button className={PRIMARY_BUTTON} disabled={busy || !newFolder.trim()}>Move</button>
      </form>
      <ErrorText error={error} />
    </Dialog>
  );
}

function NewFolderDialog({ parent }: { parent: string }) {
  const { createFolder, closeDialog } = useVaultUi();
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    try {
      await createFolder(parent, name);
      closeDialog();
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  return (
    <Dialog title={parent ? `New folder in "${parent}"` : 'New folder'} onClose={closeDialog}>
      <form
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <input
          autoFocus
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="Folder name…"
          className="w-full px-2 py-1.5 rounded-sm bg-zinc-200 dark:bg-zinc-800 outline-hidden focus:ring-1 ring-accent"
        />
        <ErrorText error={error} />
        <div className="flex justify-end gap-2">
          <button type="button" className={SECONDARY_BUTTON} onClick={closeDialog}>Cancel</button>
          <button className={PRIMARY_BUTTON} disabled={!name.trim()}>Create</button>
        </div>
      </form>
    </Dialog>
  );
}
