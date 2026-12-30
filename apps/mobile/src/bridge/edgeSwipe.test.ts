import { afterEach, describe, expect, it, vi } from 'vitest';
import { EDGE_SWIPE_EVENT, openSidebarOnEdgeSwipe } from './edgeSwipe.js';

/** Stands in for the page; vitest runs without a DOM here. */
function swipe(isCovered: boolean) {
  const click = vi.fn();
  const goBack = vi.fn(() => isCovered);
  const target = new EventTarget();
  vi.stubGlobal('window', target);
  vi.stubGlobal('document', { querySelector: () => ({ click }) });
  openSidebarOnEdgeSwipe(goBack);
  target.dispatchEvent(new Event(EDGE_SWIPE_EVENT));
  expect(goBack).toHaveBeenCalledTimes(1);
  return click;
}

describe('a left edge swipe that Android took for "back"', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('opens the sidebar', () => expect(swipe(false)).toHaveBeenCalledTimes(1));
  it('goes back while something covers the page', () => expect(swipe(true)).not.toHaveBeenCalled());
});
