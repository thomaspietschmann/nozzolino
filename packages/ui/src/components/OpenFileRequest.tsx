import { useCallback, useEffect, useRef, useState } from 'react';
import type { NoteRecord, OpenFileRequest as Request } from '@notes-app/common';
import { ipc } from '../ipc.js';
import { useBack } from '../back.js';
import { errorMessage, useStore } from '../store.js';

type NoteRequest = Extract<Request, { kind: 'note' }>;
type CopyRequest = Extract<Request, { kind: 'copy' }>;

/** Shows the note for a file, switching the vault first if needed. Returns a problem or null. */
export async function openRequestedNote({ vaultPath, relativePath }: NoteRequest): Promise<string | null> {
  const state = useStore.getState();
  if (state.vaultRoot !== vaultPath) {
    await state.openVault(vaultPath);
    if (useStore.getState().vaultRoot !== vaultPath) {
      return useStore.getState().vaultError ?? 'The vault could not be opened.';
    }
  }
  await show(await ipc.openFileNote(vaultPath, relativePath));
  return null;
}

async function show(record: NoteRecord): Promise<void> {
  const current = useStore.getState();
  current.upsertNoteRecord(record);
  current.setSearchOpen(false);
  await current.setGraphOpen(false);
  await current.selectNote(record.id);
}

/** Handles Markdown files the OS asks the app to open. */
export function OpenFileRequest() {
  const [question, setQuestion] = useState<NoteRequest | CopyRequest | null>(null);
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
        } else if (request.kind === 'copy' || request.needsConfirm) {
          setQuestion(request);
        } else {
          setNotice(await openRequestedNote(request));
        }
      });
    const unsubscribe = ipc.onOpenFileRequested(take);
    take();
    return unsubscribe;
  }, [run]);

  useBack(question !== null || notice !== null, () => {
    setQuestion(null);
    setNotice(null);
  });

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
            {question.kind === 'copy' ? (
              <>
                <h2 className="font-semibold mb-2">Copy this note into your vault?</h2>
                <p className="mb-2 break-words">
                  {question.file} is not in the open vault. A copy becomes a new note. The file
                  itself is not changed.
                </p>
              </>
            ) : (
              <>
                <h2 className="font-semibold mb-2">Open this folder as a vault?</h2>
                <p className="mb-2">
                  {question.relativePath} is not in a vault you have opened before. All Markdown
                  files in this folder and its subfolders will be shown as notes.
                </p>
                <p className="font-mono text-xs break-all mb-2">{question.vaultPath}</p>
              </>
            )}
            <div className="flex justify-end gap-2 mt-4">
              <button autoFocus className={secondary} onClick={() => setQuestion(null)}>
                Cancel
              </button>
              <button
                className={`${button} bg-accent text-white`}
                onClick={() => {
                  setQuestion(null);
                  run(async () => {
                    if (question.kind === 'copy') await show(await ipc.copyOpenFile());
                    else setNotice(await openRequestedNote(question));
                  });
                }}
              >
                {question.kind === 'copy' ? 'Copy into vault' : 'Open folder'}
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
