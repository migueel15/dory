import { useLayoutEffect, useRef, useState, type PointerEvent, type ReactNode } from "react";
import { storage, storageKeys } from "../../lib/storage";

type Box = { x: number; y: number; width: number; height: number };
type Drag = { pointer: number; resize: boolean; x: number; y: number; start: Box };

function viewport() {
  const v = window.visualViewport;
  return { width: v?.width ?? window.innerWidth, height: v?.height ?? window.innerHeight };
}

function fit(box: Box, room: ReturnType<typeof viewport>): Box {
  const width = Math.min(room.width, Math.max(240, box.width));
  const height = Math.min(room.height, Math.max(252, box.height));
  const x = Math.max(0, Math.min(room.width - width, box.x));
  const y = Math.max(0, Math.min(room.height - height, box.y));
  return { x, y, width, height };
}

export function FloatingBrowser({ id, children }: { id: string; children: ReactNode }) {
  const key = storageKeys.deviceFloat(id);
  const el = useRef<HTMLDivElement>(null);
  const drag = useRef<Drag | null>(null);
  const [room, setRoom] = useState(viewport);
  const [box, setBox] = useState<Box>(() => {
    const initial = { x: Math.max(12, room.width - 320), y: 80, width: 300, height: Math.max(300, room.height * 0.4) };
    try {
      const saved = { ...initial, ...JSON.parse(storage.get(key) ?? "{}") };
      if ([saved.x, saved.y, saved.width, saved.height].every(Number.isFinite)) return saved;
    } catch { /* use initial geometry */ }
    return initial;
  });
  const visible = fit(box, room);

  // The Android keyboard shrinks the chat beside it, while web browsers resize the visual viewport.
  useLayoutEffect(() => {
    const frame = el.current?.parentElement?.querySelector(":scope > .keyboard-follow");
    const measure = () => {
      const next = viewport();
      if (frame) next.height = Math.max(1, Math.min(next.height, frame.getBoundingClientRect().bottom));
      setRoom(next);
    };
    const observer = new ResizeObserver(measure);
    if (frame) observer.observe(frame);
    window.visualViewport?.addEventListener("resize", measure);
    window.addEventListener("resize", measure);
    measure();
    return () => {
      observer.disconnect();
      window.visualViewport?.removeEventListener("resize", measure);
      window.removeEventListener("resize", measure);
    };
  }, []);

  const begin = (e: PointerEvent<HTMLDivElement>) => {
    const handle = (e.target as Element).closest<HTMLElement>("[data-browser-handle]");
    if (!handle || !e.isPrimary || e.button !== 0) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { pointer: e.pointerId, resize: handle.dataset.browserHandle === "resize", start: visible, x: e.clientX, y: e.clientY };
  };
  const move = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d || d.pointer !== e.pointerId) return;
    const dx = e.clientX - d.x, dy = e.clientY - d.y;
    const b = d.start;
    const next = fit(d.resize
      ? { ...b, width: b.width + dx, height: b.height + dy }
      : { ...b, x: b.x + dx, y: b.y + dy }, room);
    setBox(next);
    if (e.type === "pointerup") {
      drag.current = null;
      storage.setJSON(key, next);
    }
  };
  return (
    <div ref={el} data-no-swipe className="fixed z-40 overflow-hidden rounded-xl border border-slate-300 bg-white shadow-2xl dark:border-border-strong dark:bg-surface"
      style={{ left: visible.x, top: visible.y, width: visible.width, height: visible.height }}
      onPointerDown={begin} onPointerMove={move} onPointerUp={move}
      onLostPointerCapture={(e) => { if (drag.current?.pointer === e.pointerId) drag.current = null; }}>
      {children}
      <div data-browser-handle="resize" title="Cambiar tamaño" className="absolute bottom-0 right-0 z-10 grid size-9 touch-none cursor-nwse-resize select-none place-items-end rounded-tl-xl bg-white/80 p-2 text-slate-600 dark:bg-surface/90 dark:text-foreground">
        <svg width="16" height="16" aria-hidden="true"><path d="M2 14 14 2M8 14l6-6" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" /></svg>
      </div>
    </div>
  );
}
