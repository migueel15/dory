import { useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { containBox, selectionToNormalized, type NormalizedRect, type PixelRect, type Size } from "../../lib/zone-capture";
import { ZoneCommentBox } from "./zone-comment-box";

export type ZoneCaptureMeta = {
  source: string;
  label: string;
  detail?: string;
};

export type ZoneCaptureResult = {
  crop: Blob;
  context: Blob;
  meta: ZoneCaptureMeta;
};

export type ZoneCommentSubmission = {
  mode: "send" | "add";
  comment: string;
  rect: NormalizedRect;
  capture: ZoneCaptureResult;
};

export type ZoneCommentLayerProps = {
  active: boolean;
  // Natural size of the visual content (used to map object-contain letterboxing).
  contentSize?: Size;
  // Short source name shown in the comment box before capture runs (e.g. "Navegador").
  sourceLabel: string;
  // View-specific capture contract: given a normalized [0, 1] rect, returns crop + context blobs and metadata.
  capture: (rect: NormalizedRect) => Promise<ZoneCaptureResult>;
  onSubmit: (submission: ZoneCommentSubmission) => Promise<void>;
  onCancel: () => void;
};

const MIN_SELECTION_PX = 16;

// Speech-bubble cursor (ChatCircle-inspired SVG) with hotspot at the tail tip.
const SPEECH_CURSOR =
  `url("data:image/svg+xml,${encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none"><path d="M12 3C7.03 3 3 6.58 3 11c0 1.84.7 3.53 1.88 4.88L3.5 20.5l4.98-1.32A10.1 10.1 0 0 0 12 19c4.97 0 9-3.58 9-8s-4.03-8-9-8Z" fill="#7c3aed" stroke="#ffffff" stroke-width="1.75" stroke-linejoin="round"/></svg>`,
  )}") 4 20, crosshair`;

export function ZoneCommentLayer({
  active,
  contentSize,
  sourceLabel,
  capture,
  onSubmit,
  onCancel,
}: ZoneCommentLayerProps) {
  const layerRef = useRef<HTMLDivElement>(null);
  const [layerSize, setLayerSize] = useState<Size>({ w: 0, h: 0 });
  const [drag, setDrag] = useState<{ startX: number; startY: number; curX: number; curY: number } | null>(null);
  // Finalized selection is stored in normalized [0, 1] coordinates so resizing
  // the panel never shifts it relative to the underlying visual content.
  const [selection, setSelection] = useState<NormalizedRect | null>(null);
  const [anchor, setAnchor] = useState<DOMRect | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  // Reset state whenever the layer is deactivated.
  useEffect(() => {
    if (!active) {
      setDrag(null);
      setSelection(null);
      setAnchor(null);
      setBusy(false);
      setError(null);
    }
  }, [active]);

  // Track layer dimensions for accurate box projection on resize.
  useLayoutEffect(() => {
    const el = layerRef.current;
    if (!active || !el) return;
    const update = () => {
      const r = el.getBoundingClientRect();
      setLayerSize({ w: r.width, h: r.height });
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [active]);

  // Esc cancels the selection or exits zone-comment mode.
  useEffect(() => {
    if (!active) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.isComposing || e.defaultPrevented) return;
      e.preventDefault();
      e.stopPropagation();
      if (selection) {
        setSelection(null);
        setAnchor(null);
        setError(null);
      } else {
        onCancel();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [active, selection, onCancel]);

  const contentBox = useMemo<PixelRect>(() => {
    if (contentSize && contentSize.w > 0 && contentSize.h > 0) {
      return containBox(layerSize, contentSize);
    }
    return { x: 0, y: 0, w: layerSize.w, h: layerSize.h };
  }, [layerSize, contentSize]);

  // Displayed rectangle in layer-local CSS pixels.
  const displayRect = useMemo<PixelRect | null>(() => {
    if (drag) {
      const x1 = Math.max(0, Math.min(drag.startX, drag.curX));
      const y1 = Math.max(0, Math.min(drag.startY, drag.curY));
      const x2 = Math.min(layerSize.w, Math.max(drag.startX, drag.curX));
      const y2 = Math.min(layerSize.h, Math.max(drag.startY, drag.curY));
      return { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
    }
    if (selection) {
      return {
        x: contentBox.x + selection.x * contentBox.w,
        y: contentBox.y + selection.y * contentBox.h,
        w: selection.w * contentBox.w,
        h: selection.h * contentBox.h,
      };
    }
    return null;
  }, [drag, selection, layerSize, contentBox]);

  // Keep the comment box anchor synced with the projected selection rect.
  useLayoutEffect(() => {
    const el = layerRef.current;
    if (!selection || !displayRect || !el) {
      setAnchor(null);
      return;
    }
    const updateAnchor = () => {
      const r = el.getBoundingClientRect();
      setAnchor(new DOMRect(r.left + displayRect.x, r.top + displayRect.y, displayRect.w, displayRect.h));
    };
    updateAnchor();
    window.addEventListener("resize", updateAnchor);
    window.addEventListener("scroll", updateAnchor, true);
    return () => {
      window.removeEventListener("resize", updateAnchor);
      window.removeEventListener("scroll", updateAnchor, true);
    };
  }, [selection, displayRect]);

  if (!active) return null;

  const localPoint = (e: ReactPointerEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    return {
      x: Math.max(0, Math.min(r.width, e.clientX - r.left)),
      y: Math.max(0, Math.min(r.height, e.clientY - r.top)),
    };
  };

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || busy) return;
    e.preventDefault();
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    const p = localPoint(e);
    setSelection(null);
    setAnchor(null);
    setError(null);
    setDrag({ startX: p.x, startY: p.y, curX: p.x, curY: p.y });
  };

  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!drag) return;
    e.preventDefault();
    e.stopPropagation();
    const p = localPoint(e);
    setDrag((prev) => (prev ? { ...prev, curX: p.x, curY: p.y } : null));
  };

  const finishDrag = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!drag) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    const p = localPoint(e);
    const x1 = Math.max(0, Math.min(drag.startX, p.x));
    const y1 = Math.max(0, Math.min(drag.startY, p.y));
    const x2 = Math.min(layerSize.w, Math.max(drag.startX, p.x));
    const y2 = Math.min(layerSize.h, Math.max(drag.startY, p.y));
    const w = x2 - x1;
    const h = y2 - y1;
    setDrag(null);

    if (w < MIN_SELECTION_PX || h < MIN_SELECTION_PX) return;
    const norm = selectionToNormalized({ x: x1, y: y1, w, h }, layerSize, contentSize);
    if (!norm) return;
    setSelection(norm);
  };

  const handleAction = async (mode: "send" | "add", comment: string) => {
    if (!selection || busy) return;
    setBusy(true);
    setError(null);
    try {
      const result = await capture(selection);
      await onSubmit({ mode, comment, rect: selection, capture: result });
      setSelection(null);
      setAnchor(null);
      if (mode === "send") onCancel();
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  const sizeText = selection && contentSize
    ? `${Math.max(1, Math.round(selection.w * contentSize.w))}×${Math.max(1, Math.round(selection.h * contentSize.h))} px`
    : displayRect
      ? `${Math.round(displayRect.w)}×${Math.round(displayRect.h)} px`
      : "";

  return (
    <div
      ref={layerRef}
      data-zone-comment-layer
      style={{ cursor: SPEECH_CURSOR }}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={finishDrag}
      onPointerCancel={finishDrag}
      onMouseDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
      onWheel={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.preventDefault()}
      className="absolute inset-0 z-30 select-none touch-none bg-black/5"
    >
      {displayRect && displayRect.w > 0 && displayRect.h > 0 && (
        <div
          style={{
            left: `${displayRect.x}px`,
            top: `${displayRect.y}px`,
            width: `${displayRect.w}px`,
            height: `${displayRect.h}px`,
          }}
          className="pointer-events-none absolute rounded-sm border-2 border-dashed border-violet-600 bg-violet-500/10 shadow-[0_0_0_1px_rgba(255,255,255,0.85)] dark:border-violet-400 dark:bg-violet-400/15"
        >
          <span
            aria-hidden="true"
            className="absolute -left-1.5 -top-1.5 size-3 rounded-full border-2 border-white bg-violet-600 shadow-sm dark:bg-violet-400"
          />
        </div>
      )}

      {selection && anchor && (
        <ZoneCommentBox
          anchor={anchor}
          contextLine={sizeText ? `${sourceLabel} · ${sizeText}` : sourceLabel}
          busy={busy}
          error={error}
          onSend={(comment) => void handleAction("send", comment)}
          onAdd={(comment) => void handleAction("add", comment)}
          onCancel={() => {
            setSelection(null);
            setAnchor(null);
            setError(null);
          }}
        />
      )}
    </div>
  );
}
