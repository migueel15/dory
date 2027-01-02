// The Android app lets the keyboard overlay the page and calls
// __doryKeyboard with the height it covers (CSS px) on every frame of its
// animation. Screen frames (.keyboard-follow) change height inline
// and in px: the top stays put, the bottom rises with the keyboard, and no
// shared CSS variable makes the whole document recalculate its styles.
//
// The side panels (data-keyboard="panel") stay whole behind the keyboard, and
// rise only while the field being written is inside them (data-writing). In a
// browser the keyboard shrinks the page instead, and index.css gives the panels
// that height back (--keyboard, set in main.tsx). Docks move independently
// inside a full-height view and get the inset locally while writing.
import { keyboardCovers } from "./anchor";

declare global {
  interface Window { __doryKeyboard?: (px: number) => void }
}

let current = 0;
// The last field written in. It outlives the focus, so a panel does not jump
// while the keyboard it was using goes away.
let field: Element | null = null;

const isField = (el: EventTarget | null): el is HTMLElement =>
  el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement || (el instanceof HTMLElement && el.isContentEditable);

function apply(px: number) {
  for (const el of document.querySelectorAll<HTMLElement>(".keyboard-follow")) {
    el.style.height = px > 0 ? `calc(100dvh - var(--page-chrome) - max(var(--tabbar-base, 0px), ${px}px))` : "";
  }
  for (const el of document.querySelectorAll<HTMLElement>("[data-keyboard=pad]")) {
    el.style.paddingBottom = px > 0 ? `calc(2rem + ${px}px)` : "";
  }
  // Only the closest surface follows the field. A search at the top of
  // a panel can opt out with data-keyboard="static".
  const owner = field?.closest("[data-keyboard]");
  for (const el of document.querySelectorAll<HTMLElement>("[data-keyboard=panel], [data-keyboard=dock]")) {
    const writing = el === owner;
    el.toggleAttribute("data-writing", writing);
    if (el.dataset.keyboard === "dock") {
      if (writing && px > 0) el.style.setProperty("--keyboard", `${px}px`);
      else el.style.removeProperty("--keyboard");
      continue;
    }
    el.style.marginBottom = px > 0 && writing ? `max(0px, calc(${px}px - var(--panel-below, 0px)))` : "";
  }
}

window.__doryKeyboard = (px) => {
  if (px === current) return;
  current = px;
  apply(px);
  keyboardCovers(px);
};

document.addEventListener("focusin", (e) => {
  if (!isField(e.target)) return;
  field = e.target;
  apply(current);
});

// A panel that opens over the field being written sends its keyboard away.
export function leaveField() {
  const el = document.activeElement;
  if (isField(el) && !el.closest("[data-keyboard=panel]")) el.blur();
}

// Screens mounted while the keyboard is up take its height too.
new MutationObserver(() => { if (current > 0) apply(current); }).observe(document.body, { childList: true, subtree: true });
