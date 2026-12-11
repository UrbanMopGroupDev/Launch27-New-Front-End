import { useLayoutEffect, useRef } from 'react';

// Long list pages (Time tracking, Bookings, the Launch27 lists): the title and filters stay at the top
// of the page and the list scrolls in the room left under them, so its column headers stay in view.
// The filters can wrap onto a second line, so the room left is worked out from their real height,
// which styles.css reads from this variable (.sticky-page-head).
export const HEAD_HEIGHT_VAR = '--page-head-h';

interface Measured {
  getBoundingClientRect(): { height: number };
}
interface Styled {
  style: { setProperty(name: string, value: string): void; removeProperty(name: string): void };
}
interface Observer {
  observe(el: never): void;
  disconnect(): void;
}

// Keeps the variable on `target` equal to the height of `el`. Returns the clean-up.
// Rounded up: a height one pixel too big leaves a hairline gap, one too small hides part of the headers.
export function trackHeight(el: Measured, target: Styled, observe?: (onChange: () => void) => Observer): () => void {
  const set = () => target.style.setProperty(HEAD_HEIGHT_VAR, `${Math.ceil(el.getBoundingClientRect().height)}px`);
  set();
  const observer = observe?.(set);
  observer?.observe(el as never);
  return () => {
    observer?.disconnect();
    target.style.removeProperty(HEAD_HEIGHT_VAR);
  };
}

// Put the ref on the page's <header className="page-header sticky-page-head">.
export function useStickyPageHead() {
  const ref = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    if (!ref.current) return;
    return trackHeight(ref.current, document.documentElement, typeof ResizeObserver === 'undefined' ? undefined : (onChange) => new ResizeObserver(onChange));
  }, []);
  return ref;
}
