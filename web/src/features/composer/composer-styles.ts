// Shared classes of the message boxes (start screen, threads and phones).
export const composerFrame = "relative z-10 rounded-3xl border border-slate-200 bg-white shadow-md data-[thread-drop-over]:border-accent-mark data-[thread-drop-over]:ring-2 data-[thread-drop-over]:ring-accent-mark/30 dark:border-raised dark:bg-surface";
export const composerArea = "relative block max-h-60 w-full resize-none break-words bg-transparent px-4 pb-1 pt-3.5 text-[1rem] leading-6 !outline-none placeholder:text-slate-400";

// lineButton is a plain button of the one-line box, as round as the rest.
export const lineButton = "grid size-9 shrink-0 place-items-center rounded-full text-slate-600 hover:bg-slate-100 hover:text-slate-900 dark:text-text-secondary dark:hover:bg-raised dark:hover:text-white";

// compactArea is the text of the one-line box, for the field and for the layers
// painted over it: they must match glyph for glyph.
export const compactArea = "min-h-0 overscroll-contain !px-1.5 !py-1.5 !text-[1.0625rem] sm:!text-[1rem] !leading-6 placeholder:overflow-hidden placeholder:text-ellipsis placeholder:whitespace-nowrap";

// autosizeTextarea resizes a textarea to its content without momentarily
// collapsing the layout around it: locking the parent's min-height during the
// temporary height="auto" probe prevents flex siblings (such as the chat
// scroller above the composer) from growing and clamping scrollTop, which
// otherwise makes messages jump up and snap back on every keystroke once the
// draft spans two or more lines.
// Where the browser sizes the field itself (field-sizing: content), no probe is
// needed: measuring forces a full-page layout on every keystroke, which lags on
// phones with a long chat.
const nativeSizing = typeof CSS !== "undefined" && CSS.supports?.("field-sizing", "content");

export function autosizeTextarea(el: HTMLTextAreaElement, maxHeight = Infinity) {
  if (nativeSizing) {
    el.style.setProperty("field-sizing", "content");
    el.style.maxHeight = Number.isFinite(maxHeight) ? `${maxHeight}px` : "";
    el.style.height = "";
    return;
  }
  const parent = el.parentElement;
  const prevMin = parent?.style.minHeight ?? "";
  const prevScroll = el.scrollTop;
  const locked = parent ? parent.offsetHeight : 0;
  if (parent && locked > 0) parent.style.minHeight = `${locked}px`;
  el.style.height = "auto";
  const next = Math.min(el.scrollHeight, maxHeight);
  el.style.height = `${next}px`;
  if (parent) parent.style.minHeight = prevMin;
  if (prevScroll > 0) el.scrollTop = prevScroll;
}
