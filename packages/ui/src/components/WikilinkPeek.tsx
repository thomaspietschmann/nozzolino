import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { EditorView, createReadOnlyState } from '@notes-app/editor';
import { base64ToBytes, parseFrontmatter } from '@notes-app/common';
import { useBack } from '../back.js';
import { useStore } from '../store.js';
import { ipc } from '../ipc.js';
import { createLinkedNote, findNote } from '../links.js';

/**
 * Listens for mouseover events (desktop) and long-press touch events (mobile)
 * on .wikilink elements and shows the target note, rendered and read-only. For a
 * missing note it offers to create it.
 */
/** Size of the panel in px where the window has room for it. */
const PANEL_HEIGHT = 320;
const PANEL_WIDTH = 512;
/** Distance to the window edges and to the link. */
const MARGIN = 8;
// Long-press duration in ms — just under Android's native callout (~500ms).
const LONG_PRESS_MS = 450;
// Touch move slop in px — cancel long-press if finger moves more than this.
const TOUCH_SLOP = 10;
/** A click caused by lifting the finger after a long press arrives within this time. */
const GHOST_CLICK_MS = 400;
const PANEL = '[data-testid="wikilink-peek"]';

interface Peek {
  title: string;
  /** Null if there is no such note. */
  note: { path: string; body: string } | null;
  x: number;
  linkTop: number;
  linkBottom: number;
}

export function WikilinkPeek() {
  const notes = useStore((s) => s.notes);
  const activeNoteId = useStore((s) => s.activeNoteId);
  const [peek, setPeek] = useState<Peek | null>(null);
  const hideTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const longPressTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const longPressFired = useRef(false);
  const touchStartX = useRef(0);
  const touchStartY = useRef(0);
  /** Incremented per request; a note that was read too late must not pop up. */
  const request = useRef(0);

  const cancelHide = () => {
    if (hideTimer.current) clearTimeout(hideTimer.current);
    hideTimer.current = null;
  };
  const hide = () => {
    cancelHide();
    request.current++;
    setPeek(null);
  };
  useBack(peek !== null, hide);
  const hideSoon = () => {
    cancelHide();
    hideTimer.current = setTimeout(hide, 500);
  };

  // Shared show logic for both mouse hover and long-press touch.
  const showPeekFor = (link: Element) => {
    if (link.closest(PANEL)) return;
    cancelHide();
    const current = ++request.current;
    const title = link.getAttribute('data-title') ?? '';
    const show = (note: Peek['note']) => {
      if (current !== request.current || !link.isConnected) return;
      const { left, top, bottom } = link.getBoundingClientRect();
      setPeek({ title, note, x: left, linkTop: top, linkBottom: bottom });
    };
    const note = findNote(notes, title);
    if (!note) {
      show(null);
      return;
    }
    ipc
      .readFile(note.path)
      .then((content) => show({ path: note.path, body: parseFrontmatter(content).body }))
      .catch(() => null);
  };

  // Another note was opened: the link is gone.
  useEffect(() => hide, [activeNoteId]); // eslint-disable-line react-hooks/exhaustive-deps

  // ── Desktop: mouseover / mouseout ────────────────────────────────────────
  useEffect(() => {
    const handleOver = (e: MouseEvent) => {
      const target = (e.target as HTMLElement).closest('.wikilink');
      if (!target) return;
      showPeekFor(target);
    };

    const handleOut = (e: MouseEvent) => {
      const wikilink = (e.target as HTMLElement).closest('.wikilink');
      if (!wikilink) return;
      const to = e.relatedTarget as HTMLElement | null;
      if (to && (wikilink.contains(to) || to.closest(PANEL))) return;
      hideSoon();
    };

    document.addEventListener('mouseover', handleOver);
    document.addEventListener('mouseout', handleOut);
    return () => {
      document.removeEventListener('mouseover', handleOver);
      document.removeEventListener('mouseout', handleOut);
    };
  }, [notes]); // eslint-disable-line react-hooks/exhaustive-deps

  // ── Mobile: long-press touchstart / touchend / touchmove ────────────────
  useEffect(() => {
    const handleTouchStart = (e: TouchEvent) => {
      const target = (e.target as HTMLElement).closest('.wikilink');
      if (!target) return;

      const touch = e.touches[0];
      if (!touch) return;
      touchStartX.current = touch.clientX;
      touchStartY.current = touch.clientY;
      longPressFired.current = false;

      longPressTimer.current = setTimeout(() => {
        longPressFired.current = true;
        showPeekFor(target);
      }, LONG_PRESS_MS);
    };

    const handleTouchMove = (e: TouchEvent) => {
      if (!longPressTimer.current) return;
      const touch = e.touches[0];
      if (!touch) return;
      const dx = Math.abs(touch.clientX - touchStartX.current);
      const dy = Math.abs(touch.clientY - touchStartY.current);
      if (dx > TOUCH_SLOP || dy > TOUCH_SLOP) {
        clearTimeout(longPressTimer.current);
        longPressTimer.current = null;
      }
    };

    const handleTouchEnd = () => {
      if (longPressTimer.current) {
        clearTimeout(longPressTimer.current);
        longPressTimer.current = null;
      }
      // If long-press fired, swallow the synthetic click so the wikilink
      // navigation action doesn't trigger immediately after the peek.
      if (longPressFired.current) {
        longPressFired.current = false;
        const swallow = (e: Event) => {
          e.stopPropagation();
          e.preventDefault();
        };
        document.addEventListener('click', swallow, { capture: true, once: true });
        // Without a click from this touch, the next real one must get through.
        setTimeout(() => document.removeEventListener('click', swallow, true), GHOST_CLICK_MS);
      }
    };

    const handleTouchCancel = () => {
      if (longPressTimer.current) {
        clearTimeout(longPressTimer.current);
        longPressTimer.current = null;
      }
      longPressFired.current = false;
    };

    document.addEventListener('touchstart', handleTouchStart, { passive: true });
    document.addEventListener('touchmove', handleTouchMove, { passive: true });
    document.addEventListener('touchend', handleTouchEnd, { passive: true });
    document.addEventListener('touchcancel', handleTouchCancel, { passive: true });
    return () => {
      document.removeEventListener('touchstart', handleTouchStart);
      document.removeEventListener('touchmove', handleTouchMove);
      document.removeEventListener('touchend', handleTouchEnd);
      document.removeEventListener('touchcancel', handleTouchCancel);
    };
  }, [notes]); // eslint-disable-line react-hooks/exhaustive-deps

  // ── Click-away dismissal, mouse and touch ─────────────────────────────────
  useEffect(() => {
    const handlePointerDown = (e: Event) => {
      if (!(e.target as Element).closest(PANEL)) hide();
    };
    document.addEventListener('pointerdown', handlePointerDown, true);
    return () => document.removeEventListener('pointerdown', handlePointerDown, true);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // ── Dismiss on Escape ─────────────────────────────────────────────────────
  useEffect(() => {
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') hide();
    };
    document.addEventListener('keydown', handleKey);
    return () => document.removeEventListener('keydown', handleKey);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  if (!peek) return null;

  // Flip above the wikilink when there's not enough space below.
  const spaceBelow = window.innerHeight - peek.linkBottom - 2 * MARGIN;
  const spaceAbove = peek.linkTop - 2 * MARGIN;
  const above = spaceBelow < PANEL_HEIGHT && spaceAbove > spaceBelow;
  const width = Math.min(PANEL_WIDTH, window.innerWidth - 2 * MARGIN);
  const style = {
    width,
    left: Math.max(MARGIN, Math.min(peek.x, window.innerWidth - width - MARGIN)),
    top: above ? undefined : peek.linkBottom + MARGIN,
    bottom: above ? window.innerHeight - peek.linkTop + MARGIN : undefined,
    maxHeight: Math.min(PANEL_HEIGHT, above ? spaceAbove : spaceBelow),
  };

  // Behind the app in the document, so that its editor stays the first one.
  return createPortal(
    <div
      data-testid="wikilink-peek"
      className="wikilink-peek fixed z-50 overflow-y-auto overscroll-contain bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-700 rounded-xl shadow-2xl p-3 text-sm text-zinc-700 dark:text-zinc-300"
      style={style}
      onMouseEnter={cancelHide}
      onMouseLeave={hideSoon}
      // Links are for reading only here.
      onClickCapture={(e) => {
        if ((e.target as Element).closest('a')) e.preventDefault();
      }}
    >
      {peek.note ? (
        <>
          <p className="font-semibold text-zinc-900 dark:text-white mb-1">{peek.title}</p>
          <RenderedNote key={peek.note.path} {...peek.note} />
        </>
      ) : (
        <div className="flex items-center justify-between gap-3">
          <span className="min-w-0 break-words">No note called “{peek.title}”</span>
          <button
            className="shrink-0 text-accent font-medium hover:underline"
            onClick={() => {
              hide();
              void createLinkedNote(peek.title);
            }}
          >
            Create note
          </button>
        </div>
      )}
    </div>,
    document.body
  );
}

/** The body of a note as the editor shows it, but not editable. */
function RenderedNote({ path, body }: { path: string; body: string }) {
  const mountRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!mountRef.current) return;
    const view = new EditorView(mountRef.current, {
      editable: () => false,
      state: createReadOnlyState({
        content: body,
        isResolved: (title) => findNote(useStore.getState().notes, title) !== undefined,
        resolveImageSrc: async (src) => {
          const image = await ipc.readImage(path, src);
          if (!image) return null;
          const bytes = base64ToBytes(image.base64) as BlobPart;
          return URL.createObjectURL(new Blob([bytes], { type: image.mime }));
        },
      }),
    });
    return () => view.destroy();
  }, [path, body]);

  if (!body.trim()) return <p className="italic text-zinc-400 dark:text-zinc-500">Empty note</p>;
  return <div ref={mountRef} />;
}
