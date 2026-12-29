import { useEffect } from 'react';
import { useStore } from '../store.js';

const NOTICE_MS = 8_000;

/** Short message at the bottom. Errors stay until they are dismissed. */
export function NoticeToast() {
  const { notice, setNotice } = useStore();

  useEffect(() => {
    if (!notice || notice.isError) return;
    const timer = setTimeout(() => setNotice(null), NOTICE_MS);
    return () => clearTimeout(timer);
  }, [notice, setNotice]);

  if (!notice) return null;
  return (
    <div
      role={notice.isError ? 'alert' : 'status'}
      data-testid="notice"
      className={`fixed bottom-4 left-1/2 -translate-x-1/2 z-[60] w-max max-w-[calc(100vw-2rem)] md:max-w-lg flex items-start gap-3 px-4 py-2 rounded-lg shadow-xl text-sm bg-white dark:bg-zinc-800 text-zinc-800 dark:text-zinc-200 border ${
        notice.isError ? 'border-red-500' : 'border-zinc-300 dark:border-zinc-700'
      }`}
    >
      <span className="min-w-0 break-words">{notice.text}</span>
      <button aria-label="Dismiss" onClick={() => setNotice(null)} className="shrink-0">
        ✕
      </button>
    </div>
  );
}
