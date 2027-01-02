import { useEffect, useRef, useState, type RefObject, type TouchEvent as ReactTouchEvent } from "react";
import { leaveField } from "./native-keyboard";

// Phones (below Tailwind's sm) open and close drawers by swiping.
const PHONE = 640;

// swipeBlocked says whether a touch belongs to what is under the finger: an
// element that scrolls sideways (a table, a code block, a diff), a slider, a
// view marked data-no-swipe (a device screen, a terminal, a window) or a
// pop-up, which React nests here but the page holds elsewhere.
export function swipeBlocked(target: EventTarget | null, root: Element): boolean {
  if (!(target instanceof Node) || !root.contains(target)) return true;
  for (let el = target instanceof Element ? target : null; el && el !== root; el = el.parentElement) {
    if (el.hasAttribute("data-no-swipe")) return true;
    if (el instanceof HTMLInputElement && el.type === "range") return true;
    if (el.scrollWidth > el.clientWidth + 1) {
      const overflow = getComputedStyle(el).overflowX;
      if (overflow === "auto" || overflow === "scroll") return true;
    }
  }
  return false;
}

type Gesture = { x0: number; y0: number; t0: number; axis: "x" | "y" | null; startOpen: boolean; width: number };

// useSwipeDrawer follows a horizontal swipe that opens or closes a drawer
// entering from side. progress (0 closed, 1 open) is set while the finger
// moves, so the drawer can follow it; it is null otherwise. A drawer that is
// open owns the gesture, so the drawers around it do not see it. Give its
// panel when it is narrower than the page, so it keeps up with the finger.
export function useSwipeDrawer({ side, open, setOpen, panel }: { side: "left" | "right"; open: boolean; setOpen: (open: boolean) => void; panel?: RefObject<HTMLElement | null> }) {
  const [progress, setProgress] = useState<number | null>(null);
  const gesture = useRef<Gesture | null>(null);
  const sign = side === "left" ? 1 : -1;
  useEffect(() => { if (open && window.innerWidth < PHONE) leaveField(); }, [open]);
  const cancel = () => { gesture.current = null; setProgress(null); };
  const onTouchStart = (e: ReactTouchEvent<HTMLElement>) => {
    if (window.innerWidth >= PHONE || e.touches.length !== 1 || swipeBlocked(e.target, e.currentTarget)) return;
    if (open) e.stopPropagation();
    const t = e.touches[0];
    gesture.current = { x0: t.clientX, y0: t.clientY, t0: Date.now(), axis: null, startOpen: open, width: panel?.current?.offsetWidth || e.currentTarget.clientWidth || window.innerWidth };
  };
  const onTouchMove = (e: ReactTouchEvent<HTMLElement>) => {
    const g = gesture.current;
    if (!g) return;
    if (e.touches.length !== 1) { cancel(); return; }
    const dx = (e.touches[0].clientX - g.x0) * sign;
    const dy = e.touches[0].clientY - g.y0;
    if (!g.axis) {
      if (Math.abs(dx) < 10 && Math.abs(dy) < 10) return;
      g.axis = Math.abs(dx) > Math.abs(dy) ? "x" : "y";
    }
    // Only the way that changes the drawer counts: open it when closed, close it when open.
    if (g.axis !== "x" || (g.startOpen ? dx >= 0 : dx <= 0)) { setProgress(null); return; }
    setProgress(Math.max(0, Math.min(1, (g.startOpen ? 1 : 0) + dx / g.width)));
  };
  const onTouchEnd = (e: ReactTouchEvent<HTMLElement>) => {
    const g = gesture.current;
    gesture.current = null;
    if (!g || g.axis !== "x" || progress === null) { setProgress(null); return; }
    const dx = ((e.changedTouches[0]?.clientX ?? g.x0) - g.x0) * sign;
    const velocity = dx / Math.max(1, Date.now() - g.t0);
    setOpen(g.startOpen ? !(progress < 0.7 || velocity < -0.35) : progress > 0.3 || velocity > 0.35);
    setProgress(null);
  };
  return { progress, handlers: { onTouchStart, onTouchMove, onTouchEnd, onTouchCancel: cancel } };
}
