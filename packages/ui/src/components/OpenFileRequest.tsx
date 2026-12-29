import { useCallback, useEffect, useRef, useState } from 'react';
import type { OpenFileRequest as Request } from '@notes-app/common';
import { ipc } from '../ipc.js';
import { errorMessage, useStore } from '../store.js';

type NoteRequest = Extract<Request, { kind: 'note' }>;

/** Shows the note for a file, switching the vault first if needed. Returns a problem or null. */
export async function openRequestedNote({ vaultPath, relativePath }: NoteRequest): Promise<string | null> {
  const state = useStore.getState();
  if (state.vaultRoot !== vaultPath) {
    if (state.activeConflict) {
      return 'Finish or close the conflict resolution, then open the file again.';
    }
    await state.openVault(vaultPath);
    if (useStore.getState().vaultRoot !== vaultPath) {
      return 'Unsaved changes could not be saved, so the vault was not switched.';
    }
  }
  const record = await ipc.openFileNote(vaultPath, relativePath);
  const current = useStore.getState();
  current.upsertNoteRecord(record);
  current.setSearchOpen(false);
  await current.setGraphOpen(false);
  await current.selectNote(record.id);
  return null;
}

/** Handles Markdown files the OS asks the app to open (desktop only). */
export function OpenFileRequest() {
  const [question, setQuestion] = useState<(NoteRequest & { syncUrl: string | null }) | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  /** Requests are handled one after the other: two vault switches must not overlap. */
  const queue = useRef<Promise<void>>(Promise.resolve());

  const run = useCallback((task: () => Promise<void>) => {
    queue.current = queue.current.then(task).catch((err) => setNotice(errorMessage(err)));
  }, []);

  useEffect(() => {
    if (!window.electronAPI.opensFiles) return;
    const take = () =>
      run(async () => {
        const request = await ipc.takeOpenFile();
        if (!request) return;
        setQuestion(null);
        setNotice(null);
        if (request.kind === 'rejected') {
          setNotice(`Cannot open ${request.file}. ${request.reason}`);
        } else if (request.needsConfirm) {
          const sync = await ipc.getSyncConfig();
          const syncUrl = sync.syncMode === 'server' ? (sync.serverUrl ?? null) : null;
          setQuestion({ ...request, syncUrl });
        } else {
          setNotice(await openRequestedNote(request));
        }
      });
    const unsubscribe = ipc.onOpenFileRequested(take);
    take();
    return unsubscribe;
  }, [run]);

  if (!question && !notice) return null;

  const button = 'px-3 py-1.5 rounded-lg text-sm font-medium';
  const secondary = `${button} border border-zinc-300 dark:border-zinc-700`;

  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/50 p-4">
      <div
        role="dialog"
        aria-label="Open file"
        className="w-full max-w-md rounded-xl bg-white dark:bg-zinc-900 text-zinc-900 dark:text-zinc-100 p-5 shadow-xl text-sm"
      >
        {question ? (
          <>
            <h2 className="font-semibold mb-2">Open this folder as a vault?</h2>
            <p className="mb-2">
              {question.relativePath} is not in a vault you have opened before. All Markdown files
              in this folder and its subfolders will be shown as notes.
            </p>
            <p className="font-mono text-xs break-all mb-2">{question.vaultPath}</p>
            {question.syncUrl && (
              <p className="mb-2 text-amber-600 dark:text-amber-400">
                Server sync is on: the folder will be synced with {question.syncUrl}. Its files are
                uploaded and the notes on the server are copied into it.
              </p>
            )}
            <div className="flex justify-end gap-2 mt-4">
              <button autoFocus className={secondary} onClick={() => setQuestion(null)}>
                Cancel
              </button>
              <button
                className={`${button} bg-accent text-white`}
                onClick={() => {
                  setQuestion(null);
                  run(async () => setNotice(await openRequestedNote(question)));
                }}
              >
                Open folder
              </button>
            </div>
          </>
        ) : (
          <>
            <p className="break-words">{notice}</p>
            <div className="flex justify-end mt-4">
              <button autoFocus className={secondary} onClick={() => setNotice(null)}>
                Close
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
