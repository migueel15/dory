import { useLayoutEffect, useRef, type RefObject } from "react";

// Where a pop-up opens, in one value.
//
// From the control that opens it: the side it opens to and where it extends.
// "bottom-right" goes below and grows to the right (left edges in line),
// "right-down" goes beside it and grows down (top edges in line), and a side
// alone is centred on it.
export type Place =
  | "top" | "top-left" | "top-right" | "bottom" | "bottom-left" | "bottom-right"
  | "left" | "left-up" | "left-down" | "right" | "right-up" | "right-down";
// Or in a zone of the app, whatever opens it: an element with data-area.
// "main" is the central card and "thread" the conversation under its header.
export type Area = "main" | "thread";
export type Spot = "top-left" | "top" | "top-right" | "left" | "center" | "right" | "bottom-left" | "bottom" | "bottom-right";
export type Anchor = Place | `${Area} ${Spot}`;

type Box = { left: number; top: number; right: number; bottom: number };
type Size = { width: number; height: number };
type Side = "top" | "bottom" | "left" | "right";
export type Placed = { left: number; top: number; maxHeight: number; place: Place };

const MARGIN = 8;
const PHONE = 640;
const OPPOSITE: Record<Side, Side> = { top: "bottom", bottom: "top", left: "right", right: "left" };
const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(value, max));

// placeByTrigger keeps the side asked for when the pop-up fits there, else
// takes the opposite one. With no room at either side it goes below or above,
// and its height is cut to the room left. settled keeps the side as it is.
export function placeByTrigger(trigger: Box, size: Size, view: Box, place: Place, gap: number, nudge = 0, settled = false): Placed {
  let [side, toward] = place.split("-") as [Side, string | undefined];
  const room: Record<Side, number> = {
    // What opens it may be behind the phone keyboard, out of the view.
    top: Math.min(trigger.top - gap, view.bottom) - view.top, bottom: view.bottom - trigger.bottom - gap,
    left: trigger.left - gap - view.left, right: view.right - trigger.right - gap,
  };
  const fits = (s: Side) => (s === "top" || s === "bottom" ? size.height : size.width) <= room[s];
  if (!settled && !fits(side)) {
    if (fits(OPPOSITE[side])) side = OPPOSITE[side];
    else {
      if (side === "left" || side === "right") toward = side;
      side = fits("bottom") || room.bottom >= room.top ? "bottom" : "top";
    }
  }
  const vertical = side === "top" || side === "bottom";
  const maxHeight = Math.max(0, Math.floor(Math.min(vertical ? room[side] : Infinity, view.bottom - view.top)));
  const height = Math.min(size.height, maxHeight);
  const left = vertical
    ? (toward === "right" ? trigger.left : toward === "left" ? trigger.right - size.width : (trigger.left + trigger.right - size.width) / 2) + nudge
    : side === "right" ? trigger.right + gap : trigger.left - gap - size.width;
  const top = vertical
    ? side === "bottom" ? trigger.bottom + gap : trigger.top - gap - height
    : (toward === "down" ? trigger.top : toward === "up" ? trigger.bottom - height : (trigger.top + trigger.bottom - height) / 2) + nudge;
  return {
    left: Math.round(clamp(left, view.left, Math.max(view.left, view.right - size.width))),
    top: Math.round(clamp(top, view.top, Math.max(view.top, view.bottom - height))),
    maxHeight,
    place: (toward ? `${side}-${toward}` : side) as Place,
  };
}

export function placeInArea(area: Box, size: Size, view: Box, spot: Spot): Omit<Placed, "place"> {
  const box = {
    left: Math.max(area.left + MARGIN, view.left), top: Math.max(area.top + MARGIN, view.top),
    right: Math.min(area.right - MARGIN, view.right), bottom: Math.min(area.bottom - MARGIN, view.bottom),
  };
  const maxHeight = Math.max(0, Math.floor(box.bottom - box.top));
  const height = Math.min(size.height, maxHeight);
  return {
    left: Math.round(spot.includes("left") ? box.left : spot.includes("right") ? box.right - size.width : (box.left + box.right - size.width) / 2),
    top: Math.round(spot.startsWith("top") ? box.top : spot.startsWith("bottom") ? box.bottom - height : (box.top + box.bottom - height) / 2),
    maxHeight,
  };
}

// In the Android app the keyboard lies over the page and the window keeps its
// size: native-keyboard.ts tells here how much it covers, in CSS px.
let covered = 0;
const placers = new Set<() => void>();
export function keyboardCovers(px: number) {
  covered = px;
  for (const place of placers) place();
}

// The visible part of the window: on phones the keyboard shrinks it and the
// system bars cover its edges (--safe-* in index.css).
export function viewBox(): Box {
  const v = window.visualViewport, root = getComputedStyle(document.documentElement);
  const left = v?.offsetLeft ?? 0, top = v?.offsetTop ?? 0;
  const right = left + (v?.width ?? window.innerWidth), bottom = top + (v?.height ?? window.innerHeight);
  const safe = (side: string) => parseFloat(root.getPropertyValue(`--safe-${side}`)) || 0;
  return {
    left: Math.max(left, safe("left")) + MARGIN, top: Math.max(top, safe("top")) + MARGIN,
    right: Math.min(right, window.innerWidth - safe("right")) - MARGIN, bottom: Math.min(bottom, window.innerHeight - Math.max(safe("bottom"), covered)) - MARGIN,
  };
}

// Both anchored pop-ups and selection comments track the visible viewport.
export function watchViewport(place: () => void) {
  placers.add(place);
  window.addEventListener("resize", place);
  window.visualViewport?.addEventListener("resize", place);
  window.visualViewport?.addEventListener("scroll", place);
  return () => {
    placers.delete(place);
    window.removeEventListener("resize", place);
    window.visualViewport?.removeEventListener("resize", place);
    window.visualViewport?.removeEventListener("scroll", place);
  };
}

// A transformed or contained ancestor moves the origin of what is fixed in it.
function fixedOrigin(panel: HTMLElement) {
  if (!panel.parentElement || (panel.popover && panel.matches(":popover-open"))) return { left: 0, top: 0 };
  const probe = document.createElement("div");
  probe.style.cssText = "position:fixed;left:0;top:0;width:0;height:0;margin:0;visibility:hidden";
  panel.parentElement.append(probe);
  const { left, top } = probe.getBoundingClientRect();
  probe.remove();
  return { left, top };
}

type Options = {
  open: boolean;
  // What opens it: also the fallback of a zone that is missing or too narrow.
  trigger: RefObject<HTMLElement | null> | (() => HTMLElement | null);
  panel: RefObject<HTMLElement | null>;
  at: Anchor;
  gap?: number;
  // Moves it along the edge it is in line with, to match a row with its button.
  nudge?: number;
  // At least this wide, and as wide as what opens it.
  minWidth?: number;
};

// useAnchor places a pop-up, a fixed element, at its anchor and keeps it there
// while the window, its content or what opens it change or move.
export function useAnchor({ open, trigger, panel, at, gap = 6, nudge = 0, minWidth }: Options) {
  const find = useRef(trigger);
  useLayoutEffect(() => { find.current = trigger; });
  useLayoutEffect(() => {
    const el = panel.current;
    const source = typeof find.current === "function" ? find.current() : find.current.current;
    if (!open || !el || !source) return;
    const [name, spot] = at.split(" ") as [Area, Spot | undefined];
    const area = spot ? document.querySelector<HTMLElement>(`[data-area="${name}"]`) : null;
    let settled: Place | undefined, seen = "", limit = Infinity;
    Object.assign(el.style, { position: "fixed", right: "auto", bottom: "auto", margin: "0" });

    // whole chooses the side and the height again; without it the pop-up only
    // follows its own size, so filtering a list does not make it change sides.
    const place = (whole: boolean) => {
      const from = source.getBoundingClientRect(), view = viewBox();
      if (!from.width && !from.height) return;
      const scrolled = whole ? [el, ...el.querySelectorAll<HTMLElement>("*")].filter((n) => n.scrollTop).map((n) => [n, n.scrollTop] as const) : [];
      if (whole) {
        el.style.maxHeight = "";
        if (minWidth !== undefined) el.style.width = `${Math.min(Math.max(from.width, minWidth), view.right - view.left)}px`;
      }
      const size = { width: el.offsetWidth, height: el.offsetHeight };
      if (!size.height) return;
      const zone = area?.getBoundingClientRect();
      const inZone = spot && zone && size.width + 2 * MARGIN <= zone.width && !(name === "main" && window.innerWidth < PHONE);
      let placed: Omit<Placed, "place">;
      if (inZone) placed = placeInArea(zone, size, view, spot);
      else {
        const asked = spot ? "bottom-right" : at as Place;
        const byTrigger = placeByTrigger(from, size, view, (!whole && settled) || asked, gap, nudge, !whole && !!settled);
        settled = byTrigger.place;
        placed = byTrigger;
      }
      const origin = fixedOrigin(el);
      el.style.left = `${placed.left - origin.left}px`;
      el.style.top = `${placed.top - origin.top}px`;
      if (whole) {
        limit = placed.maxHeight;
        const own = getComputedStyle(el).maxHeight;
        if (!own.endsWith("px") || parseFloat(own) > limit) el.style.maxHeight = `${limit}px`;
        for (const [n, y] of scrolled) n.scrollTop = y;
      }
      seen = `${from.left},${from.top}`;
    };
    place(true);

    let shown = el.offsetHeight > 0;
    const resized = new ResizeObserver((entries) => {
      const own = entries.every((e) => e.target === el);
      place(!own || !shown || el.offsetHeight >= limit - 1);
      shown = el.offsetHeight > 0;
    });
    for (const n of [el, source, area]) if (n) resized.observe(n);
    const whole = () => place(true);
    const scroll = (e: Event) => {
      if (e.target instanceof Node && el.contains(e.target)) return;
      const r = source.getBoundingClientRect();
      if (`${r.left},${r.top}` !== seen) place(true);
    };
    const unwatch = watchViewport(whole);
    window.addEventListener("scroll", scroll, true);
    return () => {
      resized.disconnect();
      unwatch();
      window.removeEventListener("scroll", scroll, true);
    };
  }, [open, at, gap, nudge, minWidth, panel]);
}
