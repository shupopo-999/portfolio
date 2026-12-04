import { useCallback, useEffect, useRef, useState } from 'react';
import type { MouseEvent, PointerEvent, RefObject } from 'react';

type MoveItem = (itemId: string, sectionId: string, beforeItemId: string | null) => void;
type DragTarget = {
  sectionId: string;
  beforeItemId: string | null;
  edge: 'inline' | 'block';
};
type DragView = {
  itemId: string;
  target: DragTarget | null;
};
type DragPointer = {
  itemId: string;
  pointerId: number;
  capture: Element;
  startX: number;
  startY: number;
  x: number;
  y: number;
  dragging: boolean;
  touchReadyAt?: number;
};

const TOUCH_HOLD_MS = 250;

function findTarget(root: HTMLElement, x: number, y: number): DragTarget | null {
  const section = document.elementFromPoint(x, y)?.closest<HTMLElement>('[data-canvas-section]');
  if (!section || !root.contains(section) || !section.dataset.canvasSection) return null;

  const sectionId = section.dataset.canvasSection;
  const list = section.querySelector('[data-canvas-items]');
  const cards = Array.from(list?.children ?? [])
    .filter((child): child is HTMLElement => child instanceof HTMLElement && Boolean(child.dataset.canvasItem))
    .map(element => ({ id: element.dataset.canvasItem ?? '', box: element.getBoundingClientRect() }));
  const end: DragTarget = { sectionId, beforeItemId: null, edge: 'block' };

  for (let index = 0; index < cards.length;) {
    const first = cards[index];
    let rowEnd = index + 1;
    let bottom = first.box.bottom;
    while (rowEnd < cards.length && Math.abs(cards[rowEnd].box.top - first.box.top) < 3) {
      bottom = Math.max(bottom, cards[rowEnd].box.bottom);
      rowEnd += 1;
    }

    if (y < first.box.top) return { sectionId, beforeItemId: first.id, edge: 'block' };
    if (y <= bottom) {
      if (rowEnd === index + 1) {
        const before = y < first.box.top + first.box.height / 2 ? first : cards[rowEnd];
        return before ? { sectionId, beforeItemId: before.id, edge: 'block' } : end;
      }

      const before = cards.slice(index, rowEnd).find(card => x < card.box.left + card.box.width / 2);
      if (before) return { sectionId, beforeItemId: before.id, edge: 'inline' };
      const nextRow = cards[rowEnd];
      return nextRow ? { sectionId, beforeItemId: nextRow.id, edge: 'block' } : end;
    }
    index = rowEnd;
  }
  return end;
}

function sameTarget(left: DragTarget | null, right: DragTarget | null) {
  return left?.sectionId === right?.sectionId && left?.beforeItemId === right?.beforeItemId && left?.edge === right?.edge;
}

export function useItemDrag(root: RefObject<HTMLElement | null>, moveItem?: MoveItem) {
  const pointer = useRef<DragPointer | null>(null);
  const frame = useRef<number | null>(null);
  const suppressClick = useRef(false);
  const [view, setView] = useState<DragView | null>(null);

  const cancel = useCallback(() => {
    const active = pointer.current;
    pointer.current = null;
    if (frame.current !== null) {
      cancelAnimationFrame(frame.current);
      frame.current = null;
    }
    if (active?.dragging) suppressClick.current = true;
    if (active?.capture.hasPointerCapture?.(active.pointerId)) {
      active.capture.releasePointerCapture(active.pointerId);
    }
    setView(null);
  }, []);

  const enabled = Boolean(moveItem);
  useEffect(() => {
    if (!enabled) return;
    const canvas = root.current;
    const onEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && pointer.current) cancel();
    };
    const keepTouchDragFromScrolling = (event: TouchEvent) => {
      const readyAt = pointer.current?.touchReadyAt;
      if (readyAt !== undefined && performance.now() >= readyAt && event.touches.length === 1 && event.cancelable) {
        event.preventDefault();
      }
    };
    // Allow ordinary swipes to scroll, but claim the gesture after a stationary touch hold.
    canvas?.addEventListener('touchmove', keepTouchDragFromScrolling, { passive: false });
    window.addEventListener('keydown', onEscape);
    window.addEventListener('blur', cancel);
    return () => {
      canvas?.removeEventListener('touchmove', keepTouchDragFromScrolling);
      window.removeEventListener('keydown', onEscape);
      window.removeEventListener('blur', cancel);
      cancel();
    };
  }, [enabled, cancel, root]);

  function updateFrame() {
    frame.current = null;
    const active = pointer.current;
    const canvas = root.current;
    if (!active?.dragging || !canvas) return;
    const height = window.innerHeight;
    const edge = Math.min(72, height / 5);
    const { x, y } = active;
    const canvasBounds = canvas.getBoundingClientRect();
    const previousScroll = window.scrollY;

    if (x >= canvasBounds.left && x <= canvasBounds.right && y >= 0 && y <= height) {
      const step = y < edge ? -18 * (1 - y / edge) : 18 * Math.max(0, 1 - (height - y) / edge);
      // TypeScript 4.9 omits the standard instant value.
      if (step) window.scrollBy({ top: step, behavior: 'instant' as ScrollBehavior });
    }

    const target = findTarget(canvas, x, y);
    setView(current => current && sameTarget(current.target, target) ? current : { itemId: active.itemId, target });
    if (window.scrollY !== previousScroll) frame.current = requestAnimationFrame(updateFrame);
  }

  function start(event: PointerEvent<HTMLElement>, itemId: string) {
    if (!moveItem || event.button !== 0 || pointer.current) return;
    suppressClick.current = false;
    const capture = event.target;
    if (!(capture instanceof Element) ||
      capture.closest('input, textarea, select, [contenteditable="true"], .portfolio-item-actions, .portfolio-remove-image')) return;
    const holdToDrag = event.pointerType === 'touch';
    // Capture on the click target so a press without movement can still edit text or choose an image.
    capture.setPointerCapture?.(event.pointerId);
    pointer.current = {
      itemId,
      pointerId: event.pointerId,
      capture,
      x: event.clientX,
      y: event.clientY,
      startX: event.clientX,
      startY: event.clientY,
      dragging: false,
      touchReadyAt: holdToDrag ? performance.now() + TOUCH_HOLD_MS : undefined,
    };
  }

  function move(event: PointerEvent<HTMLElement>) {
    const active = pointer.current;
    if (!active || active.pointerId !== event.pointerId) return;
    active.x = event.clientX;
    active.y = event.clientY;
    if (!active.dragging && Math.hypot(active.x - active.startX, active.y - active.startY) >= 5) {
      if (active.touchReadyAt !== undefined && performance.now() < active.touchReadyAt) {
        cancel();
        return;
      }
      active.dragging = true;
    }
    if (active.dragging && frame.current === null) frame.current = requestAnimationFrame(updateFrame);
  }

  function finish(event: PointerEvent<HTMLElement>) {
    const active = pointer.current;
    if (!active || active.pointerId !== event.pointerId) return;
    const canvas = root.current;
    const target = active.dragging && canvas ? findTarget(canvas, event.clientX, event.clientY) : null;
    cancel();
    if (target && target.beforeItemId !== active.itemId) {
      moveItem?.(active.itemId, target.sectionId, target.beforeItemId);
    }
  }

  function cancelPointer(event: PointerEvent<HTMLElement>) {
    if (pointer.current?.pointerId === event.pointerId) cancel();
  }

  function preventClickAfterDrag(event: MouseEvent<HTMLElement>) {
    if (event.detail === 0 || !suppressClick.current) return;
    suppressClick.current = false;
    event.preventDefault();
    event.stopPropagation();
  }

  return { view, start, move, finish, cancelPointer, preventClickAfterDrag };
}
