// Utilities for capturing a selected zone from a visual source:
// coordinate conversion (accounting for object-contain letterboxing),
// native-resolution cropping, and annotated context snapshots.
import { paletteColor } from "./palette.js";

export type NormalizedRect = { x: number; y: number; w: number; h: number };
export type PixelRect = { x: number; y: number; w: number; h: number };
export type Size = { w: number; h: number };

const clamp = (v: number, min: number, max: number) => Math.max(min, Math.min(max, v));

// containBox computes the rendered rectangle of an `object-contain` element of
// natural size `content` inside a box of size `container`.
export function containBox(container: Size, content: Size): PixelRect {
  if (container.w <= 0 || container.h <= 0 || content.w <= 0 || content.h <= 0) {
    return { x: 0, y: 0, w: Math.max(0, container.w), h: Math.max(0, container.h) };
  }
  const scale = Math.min(container.w / content.w, container.h / content.h);
  const w = content.w * scale;
  const h = content.h * scale;
  return {
    x: (container.w - w) / 2,
    y: (container.h - h) / 2,
    w,
    h,
  };
}

// selectionToNormalized converts a selection rectangle (in container-local CSS
// pixels) to normalized [0, 1] coordinates on the content. When `content` is
// provided, letterboxing from `object-contain` is accounted for.
// Returns null if the selection does not intersect the content area.
export function selectionToNormalized(
  selection: PixelRect,
  container: Size,
  content?: Size,
): NormalizedRect | null {
  const box = content ? containBox(container, content) : { x: 0, y: 0, w: container.w, h: container.h };
  if (box.w <= 0 || box.h <= 0) return null;

  const x1 = clamp(selection.x, box.x, box.x + box.w);
  const y1 = clamp(selection.y, box.y, box.y + box.h);
  const x2 = clamp(selection.x + selection.w, box.x, box.x + box.w);
  const y2 = clamp(selection.y + selection.h, box.y, box.y + box.h);

  const w = x2 - x1;
  const h = y2 - y1;
  if (w <= 0 || h <= 0) return null;

  return {
    x: (x1 - box.x) / box.w,
    y: (y1 - box.y) / box.h,
    w: w / box.w,
    h: h / box.h,
  };
}

// normalizedToPixelRect converts a normalized [0, 1] rect into integer pixel
// coordinates within `size`, guaranteed to be at least 1x1 when size > 0.
export function normalizedToPixelRect(rect: NormalizedRect, size: Size): PixelRect {
  if (size.w <= 0 || size.h <= 0) return { x: 0, y: 0, w: 0, h: 0 };
  const x1 = clamp(Math.round(rect.x * size.w), 0, Math.max(0, size.w - 1));
  const y1 = clamp(Math.round(rect.y * size.h), 0, Math.max(0, size.h - 1));
  const x2 = clamp(Math.round((rect.x + rect.w) * size.w), x1 + 1, size.w);
  const y2 = clamp(Math.round((rect.y + rect.h) * size.h), y1 + 1, size.h);
  return { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
}

// scaleDimensions scales `size` down proportionally so max(w, h) <= maxDim.
// Never upscales.
export function scaleDimensions(size: Size, maxDim: number): Size {
  if (size.w <= 0 || size.h <= 0 || maxDim <= 0) return { w: 0, h: 0 };
  const longest = Math.max(size.w, size.h);
  if (longest <= maxDim) return { w: Math.round(size.w), h: Math.round(size.h) };
  const ratio = maxDim / longest;
  return {
    w: Math.max(1, Math.round(size.w * ratio)),
    h: Math.max(1, Math.round(size.h * ratio)),
  };
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    if (!src.startsWith("data:") && !src.startsWith("blob:")) {
      img.crossOrigin = "anonymous";
    }
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("No se pudo cargar la imagen para capturar la zona."));
    img.src = src;
  });
}

function canvasToBlob(canvas: HTMLCanvasElement, mime: string, quality: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (blob) resolve(blob);
        else reject(new Error("No se pudo generar la imagen de la zona."));
      },
      mime,
      quality,
    );
  });
}

// captureImageZone produces a native-resolution crop of `rect` and a scaled
// context snapshot (max 1280px) with the selected zone highlighted.
export async function captureImageZone(
  src: string,
  rect: NormalizedRect,
  opts?: { maxContextDim?: number; mime?: string; quality?: number },
): Promise<{ crop: Blob; context: Blob; natural: Size; cropPx: Size }> {
  const img = await loadImage(src);
  const natural: Size = { w: img.naturalWidth || img.width, h: img.naturalHeight || img.height };
  if (natural.w <= 0 || natural.h <= 0) {
    throw new Error("La imagen no tiene dimensiones válidas.");
  }

  const mime = opts?.mime ?? "image/jpeg";
  const quality = opts?.quality ?? 0.92;
  const maxContextDim = opts?.maxContextDim ?? 1280;

  // 1. Native-resolution crop.
  const px = normalizedToPixelRect(rect, natural);
  const cropCanvas = document.createElement("canvas");
  cropCanvas.width = px.w;
  cropCanvas.height = px.h;
  const cropCtx = cropCanvas.getContext("2d");
  if (!cropCtx) throw new Error("No se pudo inicializar el lienzo de recorte.");
  cropCtx.drawImage(img, px.x, px.y, px.w, px.h, 0, 0, px.w, px.h);

  // 2. Context snapshot with the selected zone outlined.
  const ctxSize = scaleDimensions(natural, maxContextDim);
  const ctxCanvas = document.createElement("canvas");
  ctxCanvas.width = ctxSize.w;
  ctxCanvas.height = ctxSize.h;
  const ctx = ctxCanvas.getContext("2d");
  if (!ctx) throw new Error("No se pudo inicializar el lienzo de contexto.");
  ctx.drawImage(img, 0, 0, ctxSize.w, ctxSize.h);

  const zx = rect.x * ctxSize.w;
  const zy = rect.y * ctxSize.h;
  const zw = rect.w * ctxSize.w;
  const zh = rect.h * ctxSize.h;
  const strokeW = Math.max(2, Math.round(Math.min(ctxSize.w, ctxSize.h) / 360));

  // White halo under a violet dashed border so the box stands out on any background.
  ctx.save();
  ctx.strokeStyle = paletteColor("--color-white");
  ctx.lineWidth = strokeW + 2;
  ctx.strokeRect(zx, zy, zw, zh);

  ctx.strokeStyle = paletteColor("--dory-merged");
  ctx.lineWidth = strokeW;
  ctx.setLineDash([strokeW * 3, strokeW * 2]);
  ctx.strokeRect(zx, zy, zw, zh);

  // Corner pin dot at top-left.
  ctx.setLineDash([]);
  ctx.beginPath();
  ctx.arc(zx, zy, strokeW * 2.2, 0, Math.PI * 2);
  ctx.fillStyle = paletteColor("--dory-merged");
  ctx.fill();
  ctx.lineWidth = Math.max(1.5, strokeW * 0.75);
  ctx.strokeStyle = paletteColor("--color-white");
  ctx.stroke();
  ctx.restore();

  const [crop, context] = await Promise.all([
    canvasToBlob(cropCanvas, mime, quality),
    canvasToBlob(ctxCanvas, mime, quality),
  ]);

  return { crop, context, natural, cropPx: { w: px.w, h: px.h } };
}
