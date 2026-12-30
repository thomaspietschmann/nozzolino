import { useEffect, useState } from 'react';

/** Distance in px after which releasing starts a sync. */
export const PULL_DISTANCE = 90;

/** Places where dragging down already means something else. */
const EXCLUDED = 'canvas, input, textarea, [data-no-pull], [data-testid="sync-panel"]';

/** True if something under the finger can still scroll up, so that a drag scrolls. */
function canScrollUp(target: Element): boolean {
  for (let el: Element | null = target; el; el = el.parentElement) {
    if (el.scrollTop > 0) return true;
  }
  return false;
}

/**
 * Touch: calls `onSync` when a list or note that is scrolled to its top is pulled down.
 * Returns the progress of the running gesture from 0 to 1 (null: none). Passive
 * listeners, so it never blocks scrolling.
 */
export function usePullToSync(onSync: () => void): number | null {
  const [progress, setProgress] = useState<number | null>(null);

  useEffect(() => {
    let start: { x: number; y: number } | null = null;
    let pulled = 0;
    let selected = '';

    /** Changes when the finger selects text. */
    const selection = () => {
      const current = window.getSelection();
      if (!current || current.isCollapsed) return '';
      return `${current.anchorOffset}-${current.focusOffset}-${current}`;
    };
    const cancel = () => {
      start = null;
      pulled = 0;
      setProgress(null);
    };
    const onStart = (e: TouchEvent) => {
      cancel();
      const target = e.target instanceof Element ? e.target : null;
      const touch = e.touches[0];
      if (!touch || e.touches.length > 1 || !target) return;
      if (target.closest(EXCLUDED) || canScrollUp(target)) return;
      start = { x: touch.clientX, y: touch.clientY };
      selected = selection();
    };
    const onMove = (e: TouchEvent) => {
      const touch = e.touches[0];
      if (!start || !touch) return;
      const dx = touch.clientX - start.x;
      const dy = touch.clientY - start.y;
      // Another finger, scrolling, a swipe, or text that is being selected.
      const selecting = selection() !== selected;
      if (e.touches.length > 1 || dy < -10 || Math.abs(dx) > Math.max(30, dy) || selecting) {
        cancel();
        return;
      }
      pulled = dy;
      setProgress(dy > 20 ? Math.min(1, dy / PULL_DISTANCE) : null);
    };
    const onEnd = () => {
      const sync = start !== null && pulled >= PULL_DISTANCE;
      cancel();
      if (sync) onSync();
    };

    const options = { passive: true } as const;
    document.addEventListener('touchstart', onStart, options);
    document.addEventListener('touchmove', onMove, options);
    document.addEventListener('touchend', onEnd, options);
    document.addEventListener('touchcancel', cancel, options);
    return () => {
      document.removeEventListener('touchstart', onStart);
      document.removeEventListener('touchmove', onMove);
      document.removeEventListener('touchend', onEnd);
      document.removeEventListener('touchcancel', cancel);
    };
  }, [onSync]);

  return progress;
}
