// A dragged card or group header leaves the list and travels in the hand. When
// it is let go, every move starts from what is on screen at that moment: the
// card flies from the hand to its place, and the rest of the list goes on from
// where the drag preview left it, never from where things were before the drag.

const timing: KeyframeAnimationOptions = { duration: 240, easing: "cubic-bezier(0.2, 0, 0, 1)", fill: "forwards" };
const IN_HAND = "0.8";
const reducedMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

type Box = { left: number; top: number; width: number };

// lift draws a copy of a card over the page.
export function lift(card: HTMLElement, { left, top, width }: Box, opacity = IN_HAND): HTMLElement {
  const ghost = card.cloneNode(true) as HTMLElement;
  ghost.inert = true;
  ghost.setAttribute("aria-hidden", "true");
  ghost.classList.add("contrast-aaa", "rounded-lg", "bg-white", "dark:bg-raised");
  Object.assign(ghost.style, {
    position: "fixed", left: `${left}px`, top: `${top}px`, width: `${width}px`,
    pointerEvents: "none", zIndex: "1000", opacity,
  });
  document.body.appendChild(ghost);
  return ghost;
}

// release keeps the card where the hand left it until fly takes it to its
// place. If nothing claims it (its row was filtered out), it goes away alone.
export function release(card: HTMLElement, box: Box): HTMLElement {
  const ghost = lift(card, box);
  window.setTimeout(() => { if (!ghost.dataset.flying) ghost.remove(); }, 10_000);
  return ghost;
}

// fly takes a copy to the box of its real element, which stays hidden
// meanwhile. Towards a place out of view or inside something folded, it fades.
export function fly(ghost: HTMLElement, to: DOMRect, bounds: DOMRect, cover: HTMLElement | null, fade = false) {
  if (!ghost.isConnected) return;
  if (reducedMotion()) { ghost.remove(); return; }
  ghost.dataset.flying = "true";
  const from = ghost.getBoundingClientRect();
  const above = to.bottom <= bounds.top, below = to.top >= bounds.bottom;
  const top = above ? bounds.top - from.height : below ? bounds.bottom : to.top;
  cover?.animate([{ opacity: 0 }, { opacity: 0 }], { duration: timing.duration });
  const flight = ghost.animate([
    { transform: "translate3d(0, 0, 0)", width: `${from.width}px`, opacity: ghost.style.opacity },
    { transform: `translate3d(${to.left - from.left}px, ${top - from.top}px, 0)`, width: `${to.width}px`,
      opacity: fade || above || below ? 0 : 1, backgroundColor: "transparent" },
  ], timing);
  flight.onfinish = flight.oncancel = () => ghost.remove();
}

// What the list showed when the card was let go, by thread or group id.
type Drop = { id: string; tops: Map<string, number> };
let drop: Drop | null = null;
export const currentDrop = () => drop;
export const endDrop = () => { drop = null; };
export function captureDrop(id: string) {
  const tops = new Map<string, number>();
  for (const el of document.querySelectorAll<HTMLElement>("[data-thread-group], li[data-group-thread]")) {
    const key = el.dataset.threadGroup ?? el.dataset.groupThread;
    // Inside a group the preview moves the content of the row, not the row.
    const seen = el.dataset.threadGroup ? el : el.querySelector<HTMLElement>(":scope > .group-member") ?? el;
    if (key) tops.set(key, seen.getBoundingClientRect().top);
  }
  drop = { id, tops };
}
