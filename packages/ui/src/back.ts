import { useEffect, useEffectEvent } from 'react';

interface Layer {
  close: () => void;
  isView: boolean;
}

/** What is open above the note, the topmost last. */
const layers: Layer[] = [];

/**
 * While `isOpen`, Android's Back button calls `close` instead of leaving the app. `isView`
 * marks what takes the place of the note or stands next to it, instead of covering the page.
 */
export function useBack(isOpen: boolean, close: () => void, { isView = false } = {}): void {
  const closeLatest = useEffectEvent(close);
  useEffect(() => {
    if (!isOpen) return;
    const layer = { close: () => closeLatest(), isView };
    layers.push(layer);
    return () => void layers.splice(layers.indexOf(layer), 1);
  }, [isOpen, isView]);
}

/** Closes the topmost layer. False if there is none. */
export function goBack(): boolean {
  const top = layers.at(-1);
  top?.close();
  return top !== undefined;
}

/**
 * A swipe from the left edge means "open the sidebar" here and "back" to Android. It is
 * "back" while something covers the page; otherwise returns false.
 */
export function edgeSwipeBack(): boolean {
  const top = layers.at(-1);
  return top !== undefined && !top.isView && goBack();
}
