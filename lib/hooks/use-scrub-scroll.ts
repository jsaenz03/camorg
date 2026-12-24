'use client';

/**
 * useScrubScroll
 *
 * Scroll affordances for horizontal filmstrip rows on desktop mice without
 * a tilt wheel (WebKit gives them no other way in):
 *  - press-and-drag anywhere on the row scrubs it; a release that never
 *    travelled stays a plain click on the element beneath;
 *  - the vertical wheel, hovering an overflowing row, scrubs the row
 *    instead of the page (a manual non-passive listener — React's synthetic
 *    wheel events are passive and their preventDefault would throw);
 *  - touch and pen keep the native scroller (scrub sessions are mouse-only).
 *
 * Spread the returned props on the scroll container. The just-scrubbed flag
 * makes the release of a drag swallow the one click the browser then
 * synthesises, so a scrub ending on a thumbnail never fires its onClick —
 * both consumers (the photos carousel's rows and the chronology strip) have
 * compare-opening thumbnails, which is exactly what must stay quiet.
 */

import {
  useCallback,
  useEffect,
  useRef,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from 'react';

/** Pointer travel (px) before a press becomes a scrub — below it, the
    release is a plain click (the bento's band press uses the same threshold
    idea). */
const SCRUB_START_PX = 6;

interface ScrubSession {
  startX: number;
  startLeft: number;
  moved: boolean;
}

export function useScrubScroll({
  resetKey,
}: {
  /** Change → the row snaps back to its head (a filter switch can shrink
      the strip, leaving a stale scrollLeft mid-row or past the end). */
  resetKey?: unknown;
} = {}): {
  ref: RefObject<HTMLDivElement | null>;
  onPointerDown: (ev: ReactPointerEvent<HTMLDivElement>) => void;
  onClickCapture: (ev: ReactMouseEvent<HTMLDivElement>) => void;
} {
  const ref = useRef<HTMLDivElement | null>(null);
  // The live scrub session and the just-scrubbed flag sit in refs on
  // purpose: pointermove must not re-render the row (the same reasoning as
  // PhotoBento's band session).
  const sessionRef = useRef<ScrubSession | null>(null);
  /** Set by a scrub's release; the row swallows the one click the browser
      then synthesises on the element under the cursor. */
  const scrubbedRef = useRef(false);

  const onSessionMove = useCallback((ev: PointerEvent) => {
    const el = ref.current;
    const session = sessionRef.current;
    if (!el || !session) return;
    const dx = ev.clientX - session.startX;
    if (!session.moved) {
      if (Math.abs(dx) < SCRUB_START_PX) return;
      session.moved = true;
      // Text selection fights the scrub once thumbs slide under it.
      document.body.style.userSelect = 'none';
      el.classList.add('cursor-grabbing');
    }
    el.scrollLeft = session.startLeft - dx;
  }, []);

  const endSession = useCallback(
    (cancel: boolean) => {
      const session = sessionRef.current;
      sessionRef.current = null;
      window.removeEventListener('pointermove', onSessionMove);
      window.removeEventListener('pointerup', onSessionEnd);
      window.removeEventListener('pointercancel', onSessionEnd);
      window.removeEventListener('blur', onSessionEnd);
      document.body.style.userSelect = '';
      ref.current?.classList.remove('cursor-grabbing');
      // Cancel (window blur, unmount) behaves like a plain release — nothing
      // to unwind here, the flag logic just doesn't run twice.
      if (!cancel && session?.moved) {
        scrubbedRef.current = true;
        // Cleared out-of-band so keyboard activation after a scrub isn't
        // swallowed; the synthesised click always beats this timer.
        window.setTimeout(() => {
          scrubbedRef.current = false;
        }, 0);
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the session handlers are stable identities (onSessionEnd wraps this)
    [onSessionMove],
  );

  const onSessionEnd = useCallback(() => endSession(false), [endSession]);

  const onPointerDown = useCallback(
    (ev: ReactPointerEvent<HTMLDivElement>) => {
      const el = ref.current;
      // Mice only: touch and pen scrub with the native scroller, and a
      // non-primary button is not a scrub.
      if (!el || ev.pointerType !== 'mouse' || ev.button !== 0) return;
      scrubbedRef.current = false;
      sessionRef.current = { startX: ev.clientX, startLeft: el.scrollLeft, moved: false };
      window.addEventListener('pointermove', onSessionMove);
      window.addEventListener('pointerup', onSessionEnd);
      window.addEventListener('pointercancel', onSessionEnd);
      window.addEventListener('blur', onSessionEnd);
    },
    [onSessionMove, onSessionEnd],
  );

  // A scrub never outlives the row (filter swap, view change unmounts it).
  useEffect(() => () => endSession(true), [endSession]);

  // The vertical wheel scrubs an overflowing row; horizontal deltas and
  // non-overflowing rows (short month rows) keep the native behaviour.
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const onWheel = (ev: WheelEvent) => {
      if (Math.abs(ev.deltaX) >= Math.abs(ev.deltaY)) return;
      if (el.scrollWidth <= el.clientWidth) return;
      ev.preventDefault();
      el.scrollLeft += ev.deltaY;
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  useEffect(() => {
    if (ref.current) ref.current.scrollLeft = 0;
  }, [resetKey]);

  const onClickCapture = useCallback((ev: ReactMouseEvent<HTMLDivElement>) => {
    if (!scrubbedRef.current) return;
    ev.preventDefault();
    ev.stopPropagation();
  }, []);

  return { ref, onPointerDown, onClickCapture };
}
