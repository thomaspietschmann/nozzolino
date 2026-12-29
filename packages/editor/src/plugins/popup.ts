const MARGIN = 8;

/** Puts a floating element below `anchor`, or above it if there is more room, inside the window. */
export function placePopup(el: HTMLElement, anchor: { left: number; top: number; bottom: number }): void {
  // In the flow it would be as wide as the window.
  Object.assign(el.style, { position: 'fixed', zIndex: '1000', left: '0', top: '0' });
  const { offsetWidth: width, offsetHeight: height } = el;
  const left = Math.max(MARGIN, Math.min(anchor.left, window.innerWidth - width - MARGIN));
  const below = anchor.bottom + 4;
  const above = anchor.top - 4 - height;
  const fitsBelow = below + height <= window.innerHeight - MARGIN;
  Object.assign(el.style, {
    left: `${left}px`,
    top: `${fitsBelow || above < MARGIN ? below : above}px`,
  });
}
