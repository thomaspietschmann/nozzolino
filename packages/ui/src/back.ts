import { useEffect, useEffectEvent } from 'react';

/** What is open above the note, the topmost last. */
const layers: (() => void)[] = [];

/** While `isOpen`, Android's Back button calls `close` instead of leaving the app. */
export function useBack(isOpen: boolean, close: () => void): void {
  const closeLatest = useEffectEvent(close);
  useEffect(() => {
    if (!isOpen) return;
    const layer = () => closeLatest();
    layers.push(layer);
    return () => void layers.splice(layers.indexOf(layer), 1);
  }, [isOpen]);
}

/** Closes the topmost layer. False if there is none. */
export function goBack(): boolean {
  const top = layers.at(-1);
  top?.();
  return top !== undefined;
}
