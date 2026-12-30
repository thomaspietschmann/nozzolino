import { useEffect } from 'react';
import type { ReactNode } from 'react';
import { useBack } from '../back.js';

/** Small modal dialog. Esc and a click next to it close it. */
export function Dialog({ title, onClose, children }: {
  title: string;
  onClose: () => void;
  children: ReactNode;
}) {
  useBack(true, onClose);
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  return (
    <>
      <div className="fixed inset-0 z-50 bg-black/50" onClick={onClose} aria-hidden />
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className="fixed z-50 top-[15vh] left-1/2 -translate-x-1/2 w-[calc(100%-2rem)] max-w-sm max-h-[70vh] flex flex-col gap-3 p-4 rounded-xl shadow-2xl bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-700 text-sm text-zinc-800 dark:text-zinc-200"
      >
        <h2 className="font-semibold">{title}</h2>
        {children}
      </div>
    </>
  );
}

const BUTTON = 'px-3 py-1.5 rounded-lg transition-colors disabled:opacity-50';
export const PRIMARY_BUTTON = `${BUTTON} bg-accent text-white hover:opacity-90`;
export const SECONDARY_BUTTON = `${BUTTON} border border-zinc-300 dark:border-zinc-700 hover:bg-zinc-100 dark:hover:bg-zinc-800`;
