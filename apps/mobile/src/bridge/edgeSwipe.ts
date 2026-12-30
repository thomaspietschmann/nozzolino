/** Sent by MainActivity.kt when Android took a swipe from the left edge for "back". */
export const EDGE_SWIPE_EVENT = 'notes:edgeSwipe';

/** Such a swipe opens the sidebar, like one that reaches the page itself. */
export function openSidebarOnEdgeSwipe(): void {
  window.addEventListener(EDGE_SWIPE_EVENT, () => {
    const toggle = document.querySelector<HTMLElement>('[data-testid="sidebar-toggle"]');
    const isOpen = document.querySelector('aside[data-open="true"]') !== null;
    if (toggle && !isOpen) toggle.click();
  });
}
