import { DownloadSimple, X } from "@phosphor-icons/react";
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { canDownload, download } from "../lib/file-actions";
import { useFileMenu } from "./file-menu";
import { Icon } from "./icon";

const MAX_ZOOM = 6;
const CLICK_ZOOM = 2.5;
// How far, or how fast in px/ms, a swipe must go to close it.
const SWIPE_PX = 90;
const SWIPE_SPEED = 0.5;
const LEAVE_MS = 180;
const FIT = { scale: 1, x: 0, y: 0 };
type Point = { x: number; y: number };

interface Props {
  open: boolean;
  onClose: () => void;
  src: string;
  title: string;
  // The file name to download it with.
  name: string;
}

// ImageLightbox is the preview of an image: only the image over the dimmed
// page, with its title and two buttons at the top of the screen. A click, the
// wheel or a pinch zooms into it and a drag moves it. A click outside closes
// it, and so does swiping it up or down on a touch screen, while it is not
// zoomed. Diagrams and pages, which need a background and more controls, use
// VisualLightbox.
export function ImageLightbox({ open, ...props }: Props) {
  return open ? <Preview {...props} /> : null;
}

function Preview({ onClose, src, title, name }: Omit<Props, "open">) {
  const dialog = useRef<HTMLDialogElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const image = useRef<HTMLImageElement>(null);
  const [view, setView] = useState(FIT);
  const [moving, setMoving] = useState(false);
  const pointers = useRef(new Map<number, Point>());
  // Where the press began, to tell a click from a drag.
  const press = useRef<(Point & { onImage: boolean; moved: boolean; swipe: boolean; at: number; speed: number }) | null>(null);
  // How far a swipe has taken the image; it fades the rest as it goes.
  const [swipe, setSwipe] = useState(0);
  const gone = Math.min(1, Math.abs(swipe) / 400);
  // A press outside the image ends here. It closes on the click that follows, not
  // before: otherwise that click would land on what is behind.
  const outside = useRef(false);
  const zoomed = view.scale > 1;
  const menu = useFileMenu();
  const leaving = useRef(0);
  useEffect(() => () => clearTimeout(leaving.current), []);

  useEffect(() => {
    const el = dialog.current;
    if (!el || el.open) return;
    el.showModal();
    // Otherwise the first button takes the focus, and its ring.
    el.focus();
  }, []);

  // zoomAt keeps the point under the pointer in place, and moves it by (dx, dy).
  // The image never leaves a gap it could fill, so at its own size it is centred.
  const zoomAt = (at: Point, ratio: (scale: number) => number, dx = 0, dy = 0) => setView((v) => {
    const box = stage.current?.getBoundingClientRect(), img = image.current;
    if (!box || !img) return v;
    const scale = Math.min(MAX_ZOOM, Math.max(1, v.scale * ratio(v.scale))), by = scale / v.scale;
    const place = (point: number, offset: number, size: number, room: number, delta: number) => {
      const limit = Math.max(0, (size * scale - room) / 2);
      return Math.min(limit, Math.max(-limit, point - (point - offset) * by + delta));
    };
    return {
      scale,
      x: place(at.x - box.left - box.width / 2, v.x, img.offsetWidth, box.width, dx),
      y: place(at.y - box.top - box.height / 2, v.y, img.offsetHeight, box.height, dy),
    };
  });
  const toggle = (at: Point) => zoomAt(at, (scale) => (scale > 1 ? 1 / scale : CLICK_ZOOM));

  useEffect(() => {
    const el = stage.current;
    if (!el) return;
    // React listens to the wheel passively, and the page behind must not zoom.
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      // A trackpad pinch arrives as a wheel with Ctrl and much smaller steps.
      zoomAt({ x: e.clientX, y: e.clientY }, () => Math.exp(-Math.max(-100, Math.min(100, e.deltaY)) * (e.ctrlKey ? 0.01 : 0.002)));
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, []);

  const onKey = (e: React.KeyboardEvent) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const box = stage.current?.getBoundingClientRect();
    if (!box) return;
    const centre = { x: box.left + box.width / 2, y: box.top + box.height / 2 };
    const ratio = e.key === "+" || e.key === "=" ? () => 1.25 : e.key === "-" ? () => 0.8 : e.key === "0" ? (scale: number) => 1 / scale : null;
    if (ratio) { e.preventDefault(); zoomAt(centre, ratio); }
  };

  const onDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    // With the menu open, a press outside it only closes it.
    if (menu.opened || (e.pointerType === "mouse" && e.button !== 0)) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    outside.current = false;
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.current.size === 1) press.current = { x: e.clientX, y: e.clientY, onImage: e.target === image.current, moved: false, swipe: false, at: e.timeStamp, speed: 0 };
    else if (press.current) {
      // A second finger turns the swipe into a pinch.
      Object.assign(press.current, { moved: true, swipe: false });
      setSwipe(0);
    }
  };
  const onMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const from = pointers.current.get(e.pointerId), start = press.current;
    if (!from || !start) return;
    const to = { x: e.clientX, y: e.clientY };
    if (!start.moved && Math.hypot(to.x - start.x, to.y - start.y) < 5) return;
    if (!start.moved) start.swipe = e.pointerType === "touch" && !zoomed && Math.abs(to.y - start.y) > Math.abs(to.x - start.x);
    start.moved = true;
    setMoving(true);
    if (start.swipe) {
      start.speed = (to.y - from.y) / Math.max(1, e.timeStamp - start.at);
      start.at = e.timeStamp;
      pointers.current.set(e.pointerId, to);
      setSwipe(to.y - start.y);
      return;
    }
    const other = [...pointers.current].find(([id]) => id !== e.pointerId)?.[1];
    pointers.current.set(e.pointerId, to);
    if (!other) { zoomAt(to, () => 1, to.x - from.x, to.y - from.y); return; }
    // With two fingers, the point between them leads.
    const ratio = Math.hypot(to.x - other.x, to.y - other.y) / Math.max(1, Math.hypot(from.x - other.x, from.y - other.y));
    zoomAt({ x: (from.x + other.x) / 2, y: (from.y + other.y) / 2 }, () => ratio, (to.x - from.x) / 2, (to.y - from.y) / 2);
  };
  const onUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!pointers.current.delete(e.pointerId) || pointers.current.size) return;
    const start = press.current;
    press.current = null;
    setMoving(false);
    if (start?.swipe) {
      const far = e.clientY - start.y;
      // A flick counts only if it goes the way the image went and did not stop before lifting.
      const flick = far * start.speed > 0 && Math.abs(start.speed) > SWIPE_SPEED && e.timeStamp - start.at < 80;
      if (e.type === "pointercancel" || (Math.abs(far) < SWIPE_PX && !flick)) { setSwipe(0); return; }
      setSwipe(Math.sign(far) * window.innerHeight);
      leaving.current = window.setTimeout(() => dialog.current?.close(), LEAVE_MS);
      return;
    }
    if (!start || start.moved || e.type === "pointercancel") return;
    if (!start.onImage) outside.current = true;
    // With a finger it takes two taps, as in any gallery.
    else if (e.pointerType === "mouse") toggle(start);
  };

  const button = `pointer-events-auto grid size-9 place-items-center rounded-full text-white/80 outline-none hover:bg-white/15 hover:text-white focus-visible:ring-2 focus-visible:ring-white [@media(hover:none)]:size-11 ${zoomed ? "bg-black/60" : ""}`;
  return (
    <dialog ref={dialog} tabIndex={-1} data-no-swipe aria-label={title} onClose={onClose} onClick={(e) => e.stopPropagation()} onKeyDown={onKey}
      style={{ backgroundColor: `rgb(0 0 0 / ${0.9 * (1 - gone)})` }}
      className="safe-area m-0 h-dvh max-h-none w-screen max-w-none overflow-hidden p-0 text-white outline-none backdrop:bg-transparent">
      <div ref={stage} onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp}
        onClick={() => { if (outside.current) dialog.current?.close(); }}
        onDoubleClick={(e) => { if (window.matchMedia("(hover: none)").matches && e.target === image.current) toggle({ x: e.clientX, y: e.clientY }); }}
        className="grid h-full touch-none select-none place-items-center">
        <div className="notif-in">
          <img ref={image} src={src} alt={title} draggable={false}
            {...menu.props({ url: src, name, image: true }, [], () => { press.current = null; })}
            style={{ transform: `translate(${view.x}px, ${view.y + swipe}px) scale(${view.scale * (1 - gone * 0.15)})` }}
            className={`max-h-[calc(100dvh_-_8rem_-_var(--safe-top)_-_var(--safe-bottom))] max-w-[calc(100vw_-_1.5rem)] rounded-lg sm:max-w-[90vw] ${moving ? "cursor-grabbing" : `transition-transform duration-150 ease-out motion-reduce:transition-none ${zoomed ? "cursor-zoom-out" : "cursor-zoom-in"}`}`} />
        </div>
      </div>
      {/* In the corner of the screen, not of the image, so zooming never leaves them in the middle of it. */}
      <div style={{ opacity: 1 - gone }} className="pointer-events-none absolute inset-x-0 top-0 flex items-center gap-1 p-2 pl-4">
        <span className={`min-w-0 flex-1 truncate text-sm ${zoomed ? "invisible" : ""}`}>{title}</span>
        {canDownload() && <button type="button" onClick={() => void download({ url: src, name })} title="Descargar imagen" aria-label="Descargar imagen" className={button}><Icon icon={DownloadSimple} className="size-5" /></button>}
        <button type="button" onClick={() => dialog.current?.close()} title="Cerrar (Esc)" aria-label="Cerrar vista previa" className={button}><Icon icon={X} className="size-5" /></button>
      </div>
      {menu.node}
    </dialog>
  );
}
