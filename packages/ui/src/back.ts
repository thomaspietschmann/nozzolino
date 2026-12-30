import { useEffect, useRef } from 'react';

/** What is open above the note, the topmost last. */
const layers: { current: () => void }[] = [];

/** While `isOpen`, Android's Back button calls `close` instead of leaving the app. */
export function useBack(isOpen: boolean, close: () => void): void {
  const latest = useRef(close);
  latest.current = close;
  useEffect(() => {
    if (!isOpen) return;
    layers.push(latest);
    return () => void layers.splice(layers.indexOf(latest), 1);
  }, [isOpen]);
}

/** Closes the topmost layer. False if there is none. */
export function goBack(): boolean {
  const top = layers.at(-1);
  top?.current();
  return top !== undefined;
}
