import { afterEach, describe, expect, it, vi } from 'vitest';
import { EDGE_SWIPE_EVENT, openSidebarOnEdgeSwipe } from './edgeSwipe.js';

/** Stands in for the page; vitest runs without a DOM here. */
function page(isOpen: boolean) {
  const click = vi.fn();
  const target = new EventTarget();
  vi.stubGlobal('window', target);
  vi.stubGlobal('document', {
    querySelector: (selector: string) =>
      selector.startsWith('aside') ? (isOpen ? {} : null) : { click },
  });
  openSidebarOnEdgeSwipe();
  target.dispatchEvent(new Event(EDGE_SWIPE_EVENT));
  return click;
}

describe('a left edge swipe that Android took for "back"', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('opens the sidebar', () => expect(page(false)).toHaveBeenCalledTimes(1));
  it('leaves an open sidebar alone', () => expect(page(true)).not.toHaveBeenCalled());
});
