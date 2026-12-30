import { useEffect, useRef, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { X } from "@phosphor-icons/react";
import { Icon } from "./icon";

export function SheetHandle() {
  return <div aria-hidden="true" className="mx-auto mt-2.5 h-1 w-10 shrink-0 rounded-full bg-slate-400 dark:bg-zinc-500" />;
}

function inScrollable(target: EventTarget | null, root: HTMLElement): boolean {
  let el = target instanceof Element ? target : null;
  while (el && el !== root) {
    if (el.matches('input[type="range"], [role="slider"]')) return true;
    const overflowY = getComputedStyle(el).overflowY;
    if ((overflowY === "auto" || overflowY === "scroll") && el.scrollHeight > el.clientHeight) return true;
    el = el.parentElement;
  }
  return false;
}

// useSheetDrag lets the user drag a bottom drawer downward from any
// non-scrollable section to dismiss it.
export function useSheetDrag(ref: RefObject<HTMLElement | null>, onClose: () => void, enabled = true) {
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useEffect(() => {
    const el = ref.current;
    if (!enabled || !el) return;

    let startX = 0;
    let startY = 0;
    let startTime = 0;
    let dy = 0;
    let tracking = false;
    let dragging = false;
    let timer: number | undefined;

    const reset = () => {
      el.style.transform = "";
      el.style.transition = "";
    };

    const onStart = (e: TouchEvent) => {
      if (e.touches.length !== 1 || inScrollable(e.target, el)) return;
      const touch = e.touches[0];
      startX = touch.clientX;
      startY = touch.clientY;
      startTime = performance.now();
      dy = 0;
      tracking = true;
      dragging = false;
    };

    const onMove = (e: TouchEvent) => {
      if (!tracking || e.touches.length !== 1) return;
      const touch = e.touches[0];
      const nextDy = touch.clientY - startY;
      const nextDx = touch.clientX - startX;
      if (!dragging) {
        if (Math.abs(nextDy) < 6 && Math.abs(nextDx) < 6) return;
        if (nextDy <= 0 || nextDy <= Math.abs(nextDx)) { tracking = false; return; }
        dragging = true;
        el.style.transition = "none";
      }
      dy = Math.max(0, nextDy);
      e.preventDefault();
      el.style.transform = `translateY(${dy}px)`;
    };

    const onEnd = () => {
      if (!tracking) return;
      tracking = false;
      if (!dragging) return;
      dragging = false;
      const elapsed = Math.max(1, performance.now() - startTime);
      const velocity = dy / elapsed;
      const shouldClose = dy > 80 || dy > el.offsetHeight * 0.25 || (velocity > 0.5 && dy > 30);
      if (shouldClose) {
        el.style.transition = "transform 150ms ease-out";
        el.style.transform = "translateY(100%)";
        timer = window.setTimeout(() => { reset(); closeRef.current(); }, 150);
      } else {
        el.style.transition = "transform 180ms ease-out";
        el.style.transform = "";
        timer = window.setTimeout(() => { el.style.transition = ""; }, 180);
      }
    };

    el.addEventListener("touchstart", onStart, { passive: true });
    el.addEventListener("touchmove", onMove, { passive: false });
    el.addEventListener("touchend", onEnd, { passive: true });
    el.addEventListener("touchcancel", onEnd, { passive: true });
    return () => {
      window.clearTimeout(timer);
      reset();
      el.removeEventListener("touchstart", onStart);
      el.removeEventListener("touchmove", onMove);
      el.removeEventListener("touchend", onEnd);
      el.removeEventListener("touchcancel", onEnd);
    };
  }, [ref, enabled]);
}

// Sheet is how every selector opens on phones: a panel that slides up from
// the bottom over a dimmed page, full width and scrolled inside.
// A tap on the backdrop or dragging downward closes it. It lives on
// document.body so no transformed or clipped parent can cut it.
export function Sheet({ title, onClose, children, spacious = false }: { title: string; onClose: () => void; children: ReactNode; spacious?: boolean }) {
  const panel = useRef<HTMLDivElement>(null);
  useSheetDrag(panel, onClose);
  useEffect(() => {
    const el = panel.current;
    if (el && !el.contains(document.activeElement)) el.focus();
  }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopPropagation(); onClose(); } };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);
  return createPortal(
    <div data-sheet data-keyboard={spacious ? "pad" : undefined} className="fixed inset-0 z-[70] flex flex-col justify-end">
      <div aria-hidden="true" onClick={onClose} className="absolute inset-0 animate-[sheet-fade_160ms_ease-out] bg-black/40" />
      <div ref={panel} role="dialog" aria-modal="true" aria-label={title} tabIndex={-1}
        className={`relative flex animate-[sheet-up_200ms_ease-out] flex-col border-t border-slate-200 bg-white pb-[env(safe-area-inset-bottom)] shadow-2xl outline-none dark:border-border dark:bg-surface ${spacious ? "h-[min(80dvh,40rem)] min-h-0 rounded-t-2xl" : "max-h-[75dvh] rounded-t-3xl"}`}>
        <SheetHandle />
        {spacious ? (
          <div className="flex shrink-0 items-center justify-between py-2 pl-5 pr-3">
            <h2 className="text-lg font-bold">{title}</h2>
            <button type="button" aria-label="Cerrar" onClick={onClose} className="grid size-11 shrink-0 place-items-center text-slate-500 dark:text-muted">
              <Icon icon={X} className="size-5" aria-hidden="true" />
            </button>
          </div>
        ) : (
          <h2 className="shrink-0 px-5 pb-2 pt-3 text-sm font-semibold text-slate-500 dark:text-muted">{title}</h2>
        )}
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 pb-3">{children}</div>
      </div>
    </div>,
    document.body,
  );
}
