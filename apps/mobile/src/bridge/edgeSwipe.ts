/** Sent by MainActivity.kt when Android took a swipe from the left edge for "back". */
export const EDGE_SWIPE_EVENT = 'notes:edgeSwipe';

/**
 * Such a swipe opens the sidebar, like one that reaches the page itself. `goBack` closes what
 * covers the page, for example a dialog or the open sidebar, and returns false if nothing does.
 */
export function openSidebarOnEdgeSwipe(goBack: () => boolean): void {
  window.addEventListener(EDGE_SWIPE_EVENT, () => {
    if (goBack()) return;
    document.querySelector<HTMLElement>('[data-testid="sidebar-toggle"]')?.click();
  });
}
