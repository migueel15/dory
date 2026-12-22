import { useLayoutEffect, useRef, type PointerEvent as ReactPointerEvent } from "react";

type Point = { clientX: number; clientY: number };
export type ListTarget = Point & { target: Element };
type Handlers = {
  start: (handle: HTMLElement, point: Point) => void;
  hover: (point: ListTarget) => void;
  drop: (point: ListTarget) => void;
  cancel: () => void;
};

// Native HTML drag takes over the mouse wheel. Track mouse gestures on the
// scroller instead: a virtualized thread can unmount before the drop.
export function useListMouseDrag(handlers: Handlers) {
  const latest = useRef(handlers);
  useLayoutEffect(() => { latest.current = handlers; });
  const cleanup = useRef<() => void>(() => {});
  useLayoutEffect(() => () => cleanup.current(), []);

  return (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.pointerType !== "mouse" || event.button !== 0 || !event.isPrimary) return;
    const target = event.target as Element;
    if (target.closest("button,input,textarea,[contenteditable=true]")) return;
    const candidate = target.closest<HTMLElement>('summary[draggable=true], [data-group-thread] > [draggable=true]');
    const list = event.currentTarget;
    if (!candidate || !list.contains(candidate)) return;
    const handle = candidate;
    const card = handle.querySelector<HTMLElement>("[data-thread-card]") ?? handle;
    const { clientX: startX, clientY: startY, pointerId } = event;
    event.preventDefault();
    cleanup.current();
    const controller = new AbortController();
    const options = { signal: controller.signal, capture: true };
    let ghost: HTMLElement | undefined;
    let x = startX, y = startY;
    let frame = 0;
    let edgeSpeed = 0;
    function scrollEdge() {
      if (!edgeSpeed) return;
      list.scrollTop += edgeSpeed;
      frame = requestAnimationFrame(scrollEdge);
    }
    function point() {
      return { clientX: x, clientY: y, target: document.elementFromPoint(x, y) ?? document.body };
    }
    function refresh() {
      if (ghost) latest.current.hover(point());
    }
    function move(e: PointerEvent) {
      if (e.pointerId !== pointerId) return;
      if (!(e.buttons & 1)) return cancel();
      x = e.clientX;
      y = e.clientY;
      if (!ghost) {
        if (Math.hypot(x - startX, y - startY) < 5) return;
        if (!handle.isConnected) return cancel();
        list.setPointerCapture(pointerId);
        const rect = card.getBoundingClientRect();
        ghost = card.cloneNode(true) as HTMLElement;
        ghost.inert = true;
        Object.assign(ghost.style, {
          position: "fixed", left: `${rect.left}px`, top: `${rect.top}px`, width: `${rect.width}px`,
          pointerEvents: "none", zIndex: "1000", opacity: "0.8",
        });
        ghost.classList.add("rounded-lg", "bg-white", "dark:bg-raised");
        document.body.appendChild(ghost);
        latest.current.start(handle, { clientX: startX, clientY: startY });
        list.addEventListener("scroll", refresh, options);
        window.addEventListener("wheel", wheel, { ...options, passive: false });
        requestAnimationFrame(() => {
          if (!controller.signal.aborted) refresh();
        });
      }
      const bounds = list.getBoundingClientRect();
      const inside = x >= bounds.left && x <= bounds.right && y >= bounds.top && y <= bounds.bottom;
      const speed = inside ? (Math.max(0, y - bounds.bottom + 28) - Math.max(0, bounds.top + 28 - y)) / 3 : 0;
      if (speed && !edgeSpeed) frame = requestAnimationFrame(scrollEdge);
      if (!speed) cancelAnimationFrame(frame);
      edgeSpeed = speed;
      ghost.style.transform = `translate(${x - startX}px, ${y - startY}px)`;
      refresh();
    }
    function wheel(e: WheelEvent) {
      if (e.ctrlKey) return;
      e.preventDefault();
      edgeSpeed = 0;
      cancelAnimationFrame(frame);
      const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? list.clientHeight : 1;
      list.scrollTop += e.deltaY * unit;
    }
    function stop() {
      controller.abort();
      cancelAnimationFrame(frame);
      ghost?.remove();
      if (list.hasPointerCapture(pointerId)) list.releasePointerCapture(pointerId);
      cleanup.current = () => {};
    }
    function cancel() {
      stop();
      if (ghost) latest.current.cancel();
    }
    function up(e: PointerEvent) {
      if (e.pointerId !== pointerId) return;
      x = e.clientX;
      y = e.clientY;
      stop();
      if (!ghost) return;
      const end = point();
      if (list.contains(end.target) || !handle.matches("summary")) latest.current.drop(end);
      else latest.current.cancel();
    }
    cleanup.current = stop;
    list.addEventListener("dragstart", e => e.preventDefault(), options);
    window.addEventListener("pointermove", move, options);
    window.addEventListener("pointerup", up, options);
    window.addEventListener("pointercancel", cancel, options);
    window.addEventListener("blur", cancel, { signal: controller.signal });
    window.addEventListener("keydown", e => {
      if (e.key === "Escape") cancel();
    }, options);
  };
}
