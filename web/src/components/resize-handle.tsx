import { useRef, type RefObject } from "react";

type Drag = { pointer: number; start: number; from: number; right: number; body: CSSStyleDeclaration; prev: [string, string]; el: HTMLElement | null; transition: string };

// ResizeHandle lets a side panel be dragged wider or narrower.
export function ResizeHandle({ panel, width, onResize, min = 320, rest = 420, max }: { panel: RefObject<HTMLElement | null>; width: number; onResize: (w: number) => void; storageKey?: string | null; min?: number; rest?: number; max?: number }) {
  const handle = useRef<HTMLDivElement>(null);
  // One drag at a time: the handle keeps the pointer captured, so moving over an
  // iframe the panel contains does not steal the events and end the drag.
  const drag = useRef<Drag | null>(null);
  const stop = () => {
    const d = drag.current;
    if (!d) return;
    drag.current = null;
    [d.body.userSelect, d.body.cursor] = d.prev;
    if (d.el) d.el.style.transition = d.transition;
    // Releasing here is harmless when the capture is already gone; it matters
    // when the handle unmounts mid-drag and only this cleanup runs.
    try { if (handle.current?.hasPointerCapture(d.pointer)) handle.current.releasePointerCapture(d.pointer); } catch { /* already released */ }
  };
  return (
    <div ref={handle} role="separator" aria-orientation="vertical" tabIndex={0}
      className="group relative z-20 -mr-1 flex w-2 shrink-0 cursor-col-resize touch-none select-none justify-center bg-transparent"
      onPointerDown={(e) => {
        if (drag.current || e.button !== 0) return;
        const el = handle.current;
        if (!el) return;
        // Dragging must not select the conversation or the diff it crosses.
        e.preventDefault();
        window.getSelection()?.removeAllRanges();
        try { el.setPointerCapture(e.pointerId); } catch { /* pointer already gone */ }
        const body = document.body.style;
        const target = panel.current;
        drag.current = {
          pointer: e.pointerId, start: e.clientX, from: width,
          right: target?.getBoundingClientRect().right ?? window.innerWidth,
          body, prev: [body.userSelect, body.cursor], el: target, transition: target?.style.transition ?? "",
        };
        body.userSelect = "none";
        body.cursor = "col-resize";
        // The panel animates its width when it opens or closes; while dragging
        // it must follow the pointer at once, or widening lags behind the content.
        if (target) target.style.transition = "none";
      }}
      onPointerMove={(e) => {
        const d = drag.current;
        if (!d || d.pointer !== e.pointerId) return;
        onResize(Math.max(min, Math.min(d.from + d.start - e.clientX, d.right - rest, max ?? Infinity)));
      }}
      onPointerUp={(e) => { if (drag.current?.pointer === e.pointerId) stop(); }}
      onPointerCancel={(e) => { if (drag.current?.pointer === e.pointerId) stop(); }}
      onLostPointerCapture={(e) => { if (drag.current?.pointer === e.pointerId) stop(); }}>
      <span className="h-full w-0.5 bg-transparent transition-colors group-hover:bg-slate-400/80 dark:group-hover:bg-border-strong" />
    </div>
  );
}
