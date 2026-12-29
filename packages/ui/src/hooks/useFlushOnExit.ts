import { useEffect } from 'react';
import { useStore } from '../store.js';
import { ipc } from '../ipc.js';

/**
 * Saves pending edits when the app is hidden, reloaded, backgrounded or about to
 * quit. The desktop main process waits for the answer before closing the window.
 */
export function useFlushOnExit(): void {
  const flushPendingEdits = useStore((s) => s.flushPendingEdits);

  useEffect(() => {
    const flush = () => void flushPendingEdits();
    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') flush();
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('pagehide', flush);
    const offRequest = ipc.onFlushRequest(flushPendingEdits);
    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('pagehide', flush);
      offRequest();
    };
  }, [flushPendingEdits]);
}
