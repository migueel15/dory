import {
  ArrowCounterClockwise,
  MagnifyingGlassMinus,
  MagnifyingGlassPlus,
  X,
} from "@phosphor-icons/react";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";

const MIN_ZOOM = 0.25;
const MAX_ZOOM = 5;
const STEP_ZOOM = 0.25;

function clampZoom(value: number): number {
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Math.round(value * 100) / 100));
}

export function VisualLightbox({
  open,
  onClose,
  title,
  actions,
  zoomable = true,
  children,
}: {
  open: boolean;
  onClose: () => void;
  title?: string;
  actions?: ReactNode;
  zoomable?: boolean;
  children: ReactNode;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const viewportRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(1);
  const scaleRef = useRef(1);
  scaleRef.current = scale;
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const [dragging, setDragging] = useState(false);
  const dragRef = useRef<{ x: number; y: number; ox: number; oy: number } | null>(null);

  const clampOffset = useCallback((x: number, y: number, targetScale: number) => {
    const vp = viewportRef.current;
    const content = contentRef.current;
    if (!vp || !content) return { x: 0, y: 0 };
    const target = content.querySelector("svg, img") ?? content;
    const vpRect = vp.getBoundingClientRect();
    const targetRect = target.getBoundingClientRect();
    const curScale = scaleRef.current || 1;
    const baseW = targetRect.width / curScale;
    const baseH = targetRect.height / curScale;
    const scaledW = baseW * targetScale;
    const scaledH = baseH * targetScale;
    const maxX = Math.max(vpRect.width * 0.35, (scaledW - vpRect.width) / 2 + vpRect.width * 0.25);
    const maxY = Math.max(vpRect.height * 0.35, (scaledH - vpRect.height) / 2 + vpRect.height * 0.25);
    return {
      x: Math.min(maxX, Math.max(-maxX, x)),
      y: Math.min(maxY, Math.max(-maxY, y)),
    };
  }, []);

  const applyScale = useCallback(
    (updater: (prev: number) => number) => {
      setScale((prev) => {
        const next = clampZoom(updater(prev));
        setOffset((o) => clampOffset(o.x, o.y, next));
        return next;
      });
    },
    [clampOffset],
  );

  const reset = useCallback(() => {
    setScale(1);
    setOffset({ x: 0, y: 0 });
  }, []);

  const zoomIn = useCallback(() => {
    applyScale((s) => s + STEP_ZOOM);
  }, [applyScale]);

  const zoomOut = useCallback(() => {
    applyScale((s) => s - STEP_ZOOM);
  }, [applyScale]);

  useEffect(() => {
    if (!open) return;
    reset();
    const dialog = dialogRef.current;
    if (dialog && !dialog.open) {
      dialog.showModal();
    }
  }, [open, reset]);

  useEffect(() => {
    if (!open || !zoomable) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === "+" || e.key === "=") {
        e.preventDefault();
        zoomIn();
      } else if (e.key === "-" || e.key === "_") {
        e.preventDefault();
        zoomOut();
      } else if (e.key === "0") {
        e.preventDefault();
        reset();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, zoomable, zoomIn, zoomOut, reset]);

  useEffect(() => {
    if (!open || !zoomable) return;
    const el = viewportRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      if (e.ctrlKey || e.metaKey) {
        const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15;
        applyScale((s) => s * factor);
      } else if (e.shiftKey) {
        const delta = e.deltaY || e.deltaX;
        setOffset((o) => clampOffset(o.x - delta, o.y, scaleRef.current));
      } else {
        setOffset((o) => clampOffset(o.x - e.deltaX, o.y - e.deltaY, scaleRef.current));
      }
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [open, zoomable, applyScale, clampOffset]);

  if (!open) return null;

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!zoomable || e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = { x: e.clientX, y: e.clientY, ox: offset.x, oy: offset.y };
    setDragging(true);
  };

  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!dragRef.current) return;
    const dx = e.clientX - dragRef.current.x;
    const dy = e.clientY - dragRef.current.y;
    setOffset(clampOffset(dragRef.current.ox + dx, dragRef.current.oy + dy, scaleRef.current));
  };

  const endDrag = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!dragRef.current) return;
    dragRef.current = null;
    setDragging(false);
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
  };

  const onDoubleClick = () => {
    if (!zoomable) return;
    if (scale !== 1 || offset.x !== 0 || offset.y !== 0) {
      reset();
    } else {
      setScale(2);
    }
  };

  return (
    <dialog
      ref={dialogRef}
      aria-label={title || "Vista ampliada"}
      onClose={onClose}
      onClick={(e) => {
        if (e.target === e.currentTarget) e.currentTarget.close();
      }}
      className="m-auto flex h-[90dvh] w-[92vw] max-w-[1440px] flex-col overflow-hidden rounded-xl border border-slate-200 bg-white text-slate-900 shadow-2xl outline-none focus:outline-none backdrop:bg-black/75 backdrop:backdrop-blur-[2px] dark:border-border dark:bg-surface dark:text-text"
    >
      <div className="flex shrink-0 items-center justify-between gap-3 border-b border-slate-200 px-3.5 py-2 dark:border-border">
        <span className="min-w-0 truncate text-sm font-medium">{title || ""}</span>
        <div className="flex shrink-0 items-center gap-1">
          {zoomable && (
            <>
              <button
                type="button"
                onClick={zoomOut}
                disabled={scale <= MIN_ZOOM}
                aria-label="Alejar"
                title="Alejar (-)"
                className="grid size-7 place-items-center rounded-md text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-900 disabled:opacity-40 dark:text-text-secondary dark:hover:bg-raised dark:hover:text-white"
              >
                <MagnifyingGlassMinus className="size-4" />
              </button>
              <button
                type="button"
                onClick={reset}
                aria-label="Restablecer zoom"
                title="Restablecer zoom (0)"
                className="min-w-[3.25rem] rounded-md px-1.5 py-1 text-center font-mono text-xs tabular-nums text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-900 dark:text-text-secondary dark:hover:bg-raised dark:hover:text-white"
              >
                {Math.round(scale * 100)}%
              </button>
              <button
                type="button"
                onClick={zoomIn}
                disabled={scale >= MAX_ZOOM}
                aria-label="Acercar"
                title="Acercar (+)"
                className="grid size-7 place-items-center rounded-md text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-900 disabled:opacity-40 dark:text-text-secondary dark:hover:bg-raised dark:hover:text-white"
              >
                <MagnifyingGlassPlus className="size-4" />
              </button>
              <button
                type="button"
                onClick={reset}
                aria-label="Ajustar a pantalla"
                title="Ajustar a pantalla (0)"
                className="grid size-7 place-items-center rounded-md text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-900 dark:text-text-secondary dark:hover:bg-raised dark:hover:text-white"
              >
                <ArrowCounterClockwise className="size-4" />
              </button>
              <span className="mx-1 h-4 w-px bg-slate-200 dark:bg-border" aria-hidden="true" />
            </>
          )}
          {actions}
          <button
            type="button"
            aria-label="Cerrar vista ampliada"
            title="Cerrar (Esc)"
            onClick={() => dialogRef.current?.close()}
            className="grid size-7 place-items-center rounded-md text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-900 dark:hover:bg-raised dark:hover:text-white"
          >
            <X weight="regular" className="size-4" />
          </button>
        </div>
      </div>

      {zoomable ? (
        <div
          ref={viewportRef}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
          onDoubleClick={onDoubleClick}
          className={`relative flex min-h-0 flex-1 select-none items-center justify-center overflow-hidden bg-slate-50/60 p-6 dark:bg-canvas ${
            dragging ? "cursor-grabbing" : "cursor-grab"
          }`}
        >
          <div
            ref={contentRef}
            style={{
              transform: `translate3d(${offset.x}px, ${offset.y}px, 0) scale(${scale})`,
              transformOrigin: "center center",
            }}
            className="flex h-full w-full items-center justify-center transition-transform duration-75 ease-out will-change-transform"
          >
            {children}
          </div>
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-slate-50/40 dark:bg-canvas">
          {children}
        </div>
      )}
    </dialog>
  );
}
