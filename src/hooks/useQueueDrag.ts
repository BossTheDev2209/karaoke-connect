import { useCallback, useEffect, useRef, useState } from 'react';
import { dropIndex, edgeScroll, slotTop } from '@/lib/queueDrag';

const MOUSE_SLOP = 5;
const TOUCH_SLOP = 8;
const HOLD_MS = 300;

export interface QueueDrag {
  id: string;
  to: number;
  slot: number;
  height: number;
}

interface Press {
  id: string;
  touch: boolean;
  x: number;
  y: number;
  /** Pointer position inside the row, so it stays under the pointer when the list changes. */
  grab: number;
  lifted: boolean;
  end: (drop: boolean) => void;
}

const scrollParent = (element: HTMLElement): HTMLElement | null => {
  for (let el = element.parentElement; el; el = el.parentElement) {
    if (el.scrollHeight > el.clientHeight && /auto|scroll/.test(getComputedStyle(el).overflowY)) return el;
  }
  return null;
};

// The click that follows a release must not open the row's menu.
const swallowClick = () => {
  const stop = (event: Event) => { event.stopPropagation(); event.preventDefault(); };
  window.addEventListener('click', stop, { capture: true, once: true });
  window.setTimeout(() => window.removeEventListener('click', stop, { capture: true }));
};

/**
 * Reorders the rows of `listRef` by dragging: a mouse lifts a row by moving, a finger by holding.
 * Everything is found by song id, so a queue change from someone else cannot move another song.
 */
export function useQueueDrag(ids: string[], onDrop: (id: string, position: number) => void) {
  const listRef = useRef<HTMLOListElement>(null);
  const [drag, setDrag] = useState<QueueDrag | null>(null);
  const press = useRef<Press | null>(null);
  const latest = useRef({ ids, onDrop });
  latest.current = { ids, onDrop };

  useEffect(() => {
    // A lifted row must not scroll the page. It has to be listening before the touch starts.
    const hold = (event: TouchEvent) => { if (press.current?.lifted && event.cancelable) event.preventDefault(); };
    window.addEventListener('touchmove', hold, { passive: false });
    return () => {
      window.removeEventListener('touchmove', hold);
      press.current?.end(false);
    };
  }, []);

  const onPointerDown = useCallback((event: React.PointerEvent<HTMLElement>, id: string) => {
    const row = event.currentTarget;
    const target = event.target as HTMLElement;
    // the menu is a portal: React bubbles its events here although it is outside the row
    if (event.button !== 0 || !event.isPrimary || !row.contains(target) || target.closest('[data-no-drag]')) return;
    press.current?.end(false);

    const { pointerId } = event;
    let pointer = { x: event.clientX, y: event.clientY };
    let frame = 0;
    let timer = 0;
    let shown: QueueDrag | null = null;
    let lifted: HTMLElement | null = null;
    let cursor: HTMLStyleElement | null = null;
    let cancelled = false;

    const tick = () => {
      frame = requestAnimationFrame(tick);
      const list = listRef.current;
      const from = latest.current.ids.indexOf(state.id);
      // the song left the queue or started to play
      if (!list || from === -1) return cancel();
      const scroller = scrollParent(list);
      const box = scroller?.getBoundingClientRect() ?? { top: 0, bottom: window.innerHeight };
      // the sticky Now row and the remote's Add song bar cover the edges
      const sticky = list.closest('section')?.parentElement?.querySelector(':scope > .sticky');
      const pinned = sticky?.getBoundingClientRect();
      // until it sticks, the Now row is ordinary content and the edge is the top of the box
      const top = pinned && pinned.top <= box.top + 1 ? pinned.bottom : box.top;
      const bottom = Math.min(box.bottom, window.innerHeight) - (scroller ? 0 : 88);
      const step = edgeScroll(pointer.y, top, bottom);
      // a page that scrolls smoothly would restart its animation every frame
      if (step) (scroller ?? window).scrollBy({ top: step, behavior: 'instant' });

      const rows = Array.from(list.children, (el) => ({ top: (el as HTMLElement).offsetTop, height: (el as HTMLElement).offsetHeight }));
      if (rows.length !== latest.current.ids.length) return;
      const { top: home, height } = rows[from];
      const wanted = pointer.y - list.getBoundingClientRect().top - state.grab - home;
      // kept inside the list, or the lifted row would stretch the scroll area without end
      const dy = Math.round(Math.max(-home, Math.min(list.offsetHeight - height - home, wanted)));
      const to = dropIndex(rows, from, dy);
      const slot = slotTop(rows, from, to);
      // moved straight in the DOM: rendering a long list every frame would make the row lag
      lifted = list.children[from] as HTMLElement;
      lifted.style.transform = `translateY(${dy}px) scale(1.02)`;
      if (shown && shown.to === to && shown.slot === slot && shown.height === height) return;
      shown = { id: state.id, to, slot, height };
      setDrag(shown);
    };

    const lift = () => {
      const list = listRef.current;
      if (!list || cancelled) return;
      state.lifted = true;
      state.grab = state.y - row.getBoundingClientRect().top;
      window.getSelection()?.removeAllRanges();
      cursor = document.head.appendChild(document.createElement('style'));
      cursor.textContent = '*{cursor:grabbing!important;user-select:none!important}';
      tick();
    };

    const stopDragging = () => {
      window.clearTimeout(timer);
      cancelAnimationFrame(frame);
      cursor?.remove();
      if (lifted) lifted.style.transform = '';
      setDrag(null);
    };

    // Stops the drag but keeps watching for the release, to swallow its click.
    const cancel = () => {
      cancelled = true;
      stopDragging();
    };

    const end = (drop: boolean) => {
      // where the pointer is now, not where it was a frame ago
      if (drop && state.lifted && !cancelled) { cancelAnimationFrame(frame); tick(); cancelAnimationFrame(frame); }
      const result = drop && !cancelled ? shown : null;
      stopDragging();
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', abort);
      window.removeEventListener('keydown', key, true);
      window.removeEventListener('contextmenu', context, true);
      if (press.current === state) press.current = null;
      if (result && latest.current.ids.indexOf(result.id) !== result.to) latest.current.onDrop(result.id, result.to);
    };

    const move = (e: PointerEvent) => {
      if (e.pointerId !== pointerId) return;
      // the release was missed, for example while another window had the focus
      if (!state.touch && !(e.buttons & 1)) return end(false);
      pointer = { x: e.clientX, y: e.clientY };
      if (state.lifted || cancelled) return;
      const distance = Math.hypot(e.clientX - state.x, e.clientY - state.y);
      if (state.touch) {
        if (distance > TOUCH_SLOP) end(false); // a scroll, not a hold
      } else if (distance > MOUSE_SLOP) lift();
    };
    const up = (e: PointerEvent) => {
      if (e.pointerId !== pointerId) return;
      pointer = { x: e.clientX, y: e.clientY };
      if (state.lifted) swallowClick();
      end(true);
    };
    const abort = (e: PointerEvent) => { if (e.pointerId === pointerId) end(false); };
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || !state.lifted || cancelled) return;
      e.preventDefault();
      e.stopPropagation();
      cancel();
    };
    const context = (e: Event) => { if (state.touch) e.preventDefault(); };

    const state: Press = { id, touch: event.pointerType !== 'mouse', x: pointer.x, y: pointer.y, grab: 0, lifted: false, end };
    press.current = state;
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', abort);
    window.addEventListener('keydown', key, true);
    window.addEventListener('contextmenu', context, true);
    if (state.touch) timer = window.setTimeout(lift, HOLD_MS);
  }, []);

  return { listRef, drag, onPointerDown };
}
