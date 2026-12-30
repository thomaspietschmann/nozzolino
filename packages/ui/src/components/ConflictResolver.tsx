import { useCallback, useEffect, useRef, useState } from 'react';
import type { ConflictRecord } from '@notes-app/common';
import { useBack } from '../back.js';
import { errorMessage, useStore } from '../store.js';
import { ipc } from '../ipc.js';
import { getMergeDraft, setMergeDraft } from '../mergeDrafts.js';
import type { MergeDraft } from '../mergeDrafts.js';
import { lineDiff } from '@notes-app/sync';
import type { DiffSegment } from '@notes-app/sync';

interface Merge extends MergeDraft {
  /** What is in the note's file right now; differs from `base` if a newer version arrived. */
  current: string;
  otherMissing: boolean;
}

/** Content of a file, or null if it does not exist. */
async function readIfExists(path: string): Promise<string | null> {
  try {
    return await ipc.readFile(path);
  } catch (err) {
    if (errorMessage(err).includes('ENOENT')) return null;
    throw err;
  }
}

/**
 * Side-by-side view and merge editor. It covers only the note area, so other notes stay
 * reachable; the text typed so far is kept as a draft until the conflict is resolved.
 * Render with a key per conflict. The note's editor stays mounted underneath, because it
 * may hold text that could not be saved.
 */
export function ConflictResolver({ conflict }: { conflict: ConflictRecord }) {
  const { notes, vaultRoot, resolveConflict, setActiveConflict, flushPendingEdits } = useStore();
  const { notePath, conflictFilePath } = conflict;

  const [merge, setMerge] = useState<Merge | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const textRef = useRef<HTMLTextAreaElement>(null);

  const close = useCallback(() => setActiveConflict(null), [setActiveConflict]);

  /** Null if pending edits could not be saved. */
  const readMerge = useCallback(async (): Promise<Merge | null> => {
    // Save pending edits first so that they are part of the "current" version.
    if (!(await flushPendingEdits())) return null;
    const [file, other] = await Promise.all([readIfExists(notePath), readIfExists(conflictFilePath)]);
    const draft = getMergeDraft(vaultRoot, conflictFilePath);
    if (other === null && !draft) throw new Error('The conflict copy no longer exists.');
    const current = file ?? '';
    return {
      current,
      text: draft?.text ?? current,
      base: draft?.base ?? current,
      other: other ?? draft!.other,
      otherMissing: other === null,
    };
  }, [notePath, conflictFilePath, vaultRoot, flushPendingEdits]);

  const load = useCallback(
    () =>
      readMerge().then(
        (next) => {
          // Resolving would drop unsaved text; the save error banner explains why.
          if (!next) return close();
          setError(null);
          setMerge(next);
        },
        (err: unknown) => setError(errorMessage(err))
      ),
    [readMerge, close]
  );

  useEffect(() => void load(), [load]);

  // Follow both files while merging; `load` keeps the text typed so far.
  useEffect(() => {
    const offs = [
      ipc.onFileChanged((e) => {
        if (e.relativePath === notePath && e.event !== 'unlink') void load();
      }),
      ipc.onConflictRemoved((path) => {
        if (path === conflictFilePath) void load();
      }),
    ];
    return () => offs.forEach((off) => off());
  }, [notePath, conflictFilePath, load]);

  const loaded = merge !== null;
  // Typing must go here and not into the note's editor underneath.
  useEffect(() => {
    if (loaded) textRef.current?.focus();
  }, [loaded]);

  useBack(true, close);

  // Capture phase: decide before Escape closes the palette or panel that it was meant for.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const { searchOpen, helpOpen, showSyncPanel } = useStore.getState();
      if (e.key === 'Escape' && !searchOpen && !helpOpen && !showSyncPanel) close();
    };
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  }, [close]);

  const edit = (text: string) => {
    if (!merge) return;
    setMerge({ ...merge, text });
    setMergeDraft(vaultRoot, conflictFilePath, { text, base: merge.base, other: merge.other });
  };

  const startOver = () => {
    setMergeDraft(vaultRoot, conflictFilePath, null);
    void load();
  };

  const handleResolve = async () => {
    if (!merge) return;
    setSaving(true);
    setError(null);
    try {
      await resolveConflict(conflict, merge.text, merge.base);
    } catch (err) {
      setError(`Could not save the merged note: ${errorMessage(err)}`);
    } finally {
      setSaving(false);
    }
  };

  const noteTitle = notes.find((n) => n.path === notePath)?.title ?? notePath;
  const segments: DiffSegment[] = merge ? lineDiff(merge.current, merge.other) : [];

  return (
    <div
      data-testid="conflict-resolver"
      data-no-pull
      className="absolute inset-x-0 bottom-0 top-12 md:top-9 z-20 flex flex-col bg-white dark:bg-zinc-950 text-zinc-900 dark:text-zinc-100"
    >
      {/* Header */}
      <div className="flex items-center gap-3 px-4 md:px-6 py-3 border-b border-zinc-200 dark:border-zinc-800 shrink-0">
        <span className="text-red-400 text-lg shrink-0">⚠</span>
        <h2 className="flex-1 font-semibold text-base truncate">Resolve conflict: {noteTitle}</h2>
        <button
          onClick={close}
          className="p-1.5 rounded-sm hover:bg-zinc-100 dark:hover:bg-zinc-800 text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-white transition-colors text-sm leading-none"
          title="Close (Escape)"
        >
          ✕
        </button>
      </div>

      {error && (
        <div
          role="alert"
          data-testid="merge-error"
          className="flex items-center gap-3 px-4 md:px-6 py-2 text-xs text-red-600 dark:text-red-300 bg-red-500/10"
        >
          <span className="flex-1">{error}</span>
          {!merge && (
            <button className="underline" onClick={() => void load()}>
              Try again
            </button>
          )}
        </div>
      )}
      {merge && merge.current !== merge.base && (
        <div
          role="status"
          data-testid="merge-outdated"
          className="flex items-center gap-3 px-4 md:px-6 py-2 text-xs bg-amber-500/10 text-amber-700 dark:text-amber-300"
        >
          <span className="flex-1">
            The note has changed since you started merging. “Mark as resolved” saves your text and
            keeps the newer version as another conflict.
          </span>
          <button className="underline shrink-0" onClick={startOver}>
            Discard my text and start over
          </button>
        </div>
      )}
      {merge?.otherMissing && (
        <div
          role="status"
          data-testid="merge-gone"
          className="px-4 md:px-6 py-2 text-xs bg-amber-500/10 text-amber-700 dark:text-amber-300"
        >
          The conflict copy was removed, probably because the conflict was resolved on another
          device. Your text is still here.
        </div>
      )}

      <div className="flex-1 flex flex-col overflow-hidden p-4 gap-4 min-h-0">
        {!merge ? (
          <div className="flex-1 flex items-center justify-center text-zinc-400 dark:text-zinc-500 text-sm">
            {error ? 'The versions could not be loaded.' : 'Loading…'}
          </div>
        ) : (
          <>
            {/* Side-by-side diff */}
            <div className="flex gap-2 md:gap-4 min-h-0 flex-[0_0_40%]">
              <DiffColumn title="Current" segments={segments} side="current" />
              <DiffColumn title="Conflict copy" segments={segments} side="conflict" />
            </div>

            {/* Merge editor */}
            <div className="flex flex-col flex-1 min-h-0 gap-1.5">
              <label className="text-xs text-zinc-500 dark:text-zinc-400 font-medium uppercase tracking-wide shrink-0">
                Merged result — edit freely
              </label>
              <textarea
                ref={textRef}
                data-testid="merge-text"
                value={merge.text}
                onChange={(e) => edit(e.target.value)}
                className="flex-1 bg-zinc-50 dark:bg-zinc-900 border border-zinc-300 dark:border-zinc-700 rounded-sm p-3 text-sm font-mono text-zinc-900 dark:text-zinc-100 resize-none focus:outline-hidden focus:border-zinc-400 dark:focus:border-zinc-500 min-h-0"
                spellCheck={false}
              />
            </div>
          </>
        )}
      </div>

      {/* Footer */}
      <div className="flex items-center justify-end gap-3 px-4 md:px-6 py-3 border-t border-zinc-200 dark:border-zinc-800 shrink-0">
        <button
          onClick={close}
          className="px-4 py-2 rounded-sm text-sm text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-white hover:bg-zinc-100 dark:hover:bg-zinc-800 transition-colors"
        >
          Finish later
        </button>
        <button
          onClick={() => void handleResolve()}
          disabled={saving || !merge}
          className="px-4 py-2 rounded-sm text-sm font-medium bg-emerald-700 hover:bg-emerald-600 text-white transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
        >
          {saving ? 'Saving…' : 'Mark as resolved'}
        </button>
      </div>
    </div>
  );
}

interface DiffColumnProps {
  title: string;
  segments: DiffSegment[];
  side: 'current' | 'conflict';
}

function DiffColumn({ title, segments, side }: DiffColumnProps) {
  return (
    <div className="flex-1 flex flex-col min-w-0 min-h-0">
      <div className="text-xs text-zinc-500 dark:text-zinc-400 font-medium uppercase tracking-wide mb-1 shrink-0">
        {title}
      </div>
      <div className="flex-1 overflow-auto rounded-sm bg-zinc-50 dark:bg-zinc-900 border border-zinc-300 dark:border-zinc-700 p-3 font-mono text-xs leading-5 whitespace-pre-wrap break-words min-h-0">
        {segments.map((seg, i) => {
          // 'added' = present in conflict, absent in current; 'removed' = opposite
          const visible =
            seg.type === 'equal' ||
            (side === 'current' && seg.type === 'removed') ||
            (side === 'conflict' && seg.type === 'added');
          if (!visible) return null;

          const cls =
            seg.type === 'equal'
              ? 'text-zinc-500 dark:text-zinc-400'
              : seg.type === 'added'
                ? 'bg-emerald-50 dark:bg-emerald-950 text-emerald-700 dark:text-emerald-300'
                : 'bg-red-50 dark:bg-red-950 text-red-600 dark:text-red-300';

          return (
            <span key={i} className={cls}>
              {seg.value}
            </span>
          );
        })}
      </div>
    </div>
  );
}
