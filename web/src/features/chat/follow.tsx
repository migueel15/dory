import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { ArrowDown,ArrowUp } from "@phosphor-icons/react";
import { Icon } from "../../components/icon";
import { events } from "../../lib/store";

// useFollow keeps a scroller pinned to the end unless the user scrolled up,
// and says when the end is far enough to offer a way back.
export function useFollow(deps: unknown[]) {
  const scroller = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  // Where the last scroll left the view: only a move up is the user leaving the end.
  const lastTop = useRef(0);
  // True while "Ir al final" glides down, so its own steps do not unpin.
  const chasing = useRef(false);
  const [away, setAway] = useState(false);
  const anchor = useRef<{ id: string; offset: number } | null>(null);
  const toEnd = () => {
    const el = scroller.current;
    if (el) { el.scrollTop = el.scrollHeight; lastTop.current = el.scrollTop; }
    anchor.current = null; // an anchor from an earlier visit up would jump the view back there
  };
  // Away from the end, the message under the top of the view is the anchor:
  // whatever grows or shrinks around it (a step list collapsing, the answer
  // ending, heights painted late), the view keeps it at the same place.
  const mark = () => {
    const el = scroller.current;
    if (!el) return;
    const top = el.getBoundingClientRect().top;
    anchor.current = null;
    for (const n of Array.from(el.querySelectorAll<HTMLElement>("[data-anchor]"))) {
      const r = n.getBoundingClientRect();
      if (r.bottom > top) { anchor.current = { id: n.dataset.anchor!, offset: r.top - top }; return; }
    }
  };
  const hold = () => {
    const el = scroller.current;
    const a = anchor.current;
    if (!el || !a) return;
    const n = el.querySelector<HTMLElement>(`[data-anchor="${CSS.escape(a.id)}"]`);
    if (!n) return mark();
    const delta = n.getBoundingClientRect().top - el.getBoundingClientRect().top - a.offset;
    if (Math.abs(delta) >= 1) { el.scrollTop += delta; lastTop.current = el.scrollTop; }
  };
  const settle = () => { if (pinned.current) toEnd(); else hold(); };
  useLayoutEffect(() => {
    settle();
  }, deps); // eslint-disable-line react-hooks/exhaustive-deps
  // Content also grows without new messages (code highlighted late, a step
  // opened, the composer taller): keep the end in view while pinned.
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    // While "Ir al final" glides, its own steps move the view: correcting it
    // here would snap the glide to the end.
    const ro = new ResizeObserver(() => { if (!chasing.current) settle(); });
    const watch = () => { ro.disconnect(); ro.observe(el); for (const c of Array.from(el.children)) ro.observe(c); };
    watch();
    const mo = new MutationObserver(watch);
    mo.observe(el, { childList: true });
    return () => { ro.disconnect(); mo.disconnect(); };
  }, []);
  // Only the user's own gesture leaves the end: the browser also moves the
  // view by itself (heights of messages painted late, scroll anchoring), and
  // those moves must not unpin.
  const touched = useRef(0);
  const held = useRef(false);
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const touch = () => { touched.current = Date.now(); chasing.current = false; };
    const down = () => { touched.current = Date.now(); };
    // A gesture up leaves the end at once, before content growing in the same
    // frame can pull the view back down and make it flicker.
    // Mark the anchor now: content may grow before the scroll event arrives,
    // and holding with no anchor or an old one moves the view.
    const leave = () => { touch(); if (pinned.current) { pinned.current = false; mark(); } };
    // A box inside the chat that scrolls on its own (a long command output, a
    // reasoning panel) takes the wheel or the key: its scroll must not unpin.
    const inner = (target: EventTarget | null, dir: -1 | 1) => {
      if (!(target instanceof Element) || target === el) return false;
      for (let n: Element | null = target; n && n !== el; n = n.parentElement) {
        const oy = getComputedStyle(n).overflowY;
        if (oy !== "auto" && oy !== "scroll") continue;
        if (n.scrollHeight <= n.clientHeight + 1) continue;
        const room = dir < 0 ? n.scrollTop > 0 : n.scrollTop + n.clientHeight < n.scrollHeight - 1;
        if (room) return true;
      }
      return false;
    };
    const wheel = (e: WheelEvent) => { if (e.deltaY < 0) { if (!inner(e.target, -1)) leave(); } else down(); };
    const key = (e: KeyboardEvent) => {
      const up = ["ArrowUp", "PageUp", "Home"].includes(e.key);
      if (up) { if (!inner(e.target, -1)) leave(); }
      else if (["ArrowDown", "PageDown", "End", " "].includes(e.key)) down();
    };
    const pointer = (e: PointerEvent) => { if (e.target === el) { held.current = true; touch(); } }; // the scrollbar
    const release = () => { held.current = false; };
    // A page rendered in a frame is another document: its wheel and keys never
    // reach el, so the page reports a gesture up itself.
    const framed = (e: MessageEvent) => { if (e.data?.doryUp && Array.from(el.querySelectorAll("iframe")).some((f) => f.contentWindow === e.source)) leave(); };
    window.addEventListener("message", framed);
    window.addEventListener("pointerup", release);
    el.addEventListener("wheel", wheel, { passive: true });
    el.addEventListener("touchmove", touch, { passive: true });
    el.addEventListener("keydown", key);
    el.addEventListener("pointerdown", pointer);
    return () => { el.removeEventListener("wheel", wheel); el.removeEventListener("touchmove", touch); el.removeEventListener("keydown", key); el.removeEventListener("pointerdown", pointer); window.removeEventListener("pointerup", release); window.removeEventListener("message", framed); };
  }, []);
  const onScroll = () => {
    const el = scroller.current;
    if (!el) return;
    const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
    const up = el.scrollTop < lastTop.current - 1;
    lastTop.current = el.scrollTop;
    // The glide of "Ir al final" is done once it reaches the end: its own
    // steps must not read as the user leaving.
    if (distance < 2) chasing.current = false;
    // A move is the user's after a gesture, or with the pointer over a frame,
    // whose page may not have reported it. A move up by the user leaves the end
    // even within the last pixels; only the user (or "Ir al final") pins there:
    // content shrinking under the view clamps it there too.
    const mine = held.current || chasing.current || Date.now() - touched.current < 1000 || !!el.querySelector("iframe:hover");
    if (up && !chasing.current && mine) { if (pinned.current) anchor.current = null; pinned.current = false; }
    else if (distance < 40 && !up && (pinned.current || mine)) { pinned.current = true; chasing.current = false; }
    // A glide in progress is already heading there; snapping would be a jump.
    else if (pinned.current && !chasing.current) toEnd(); // the browser moved the view; go back to the end
    if (!pinned.current) mark();
    setAway(!pinned.current && distance > 200);
  };
  const follow = useCallback((smooth = false) => {
    pinned.current = true;
    const el = scroller.current;
    if (!el) return;
    const glide = smooth && !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    chasing.current = glide;
    el.scrollTo({ top: el.scrollHeight, behavior: glide ? "smooth" : "auto" });
  }, []);
  // jump takes the view to a turn from the index. A far one starts the glide
  // close to it: crossing the whole conversation would only be a blur.
  const jump = useCallback((id: string) => {
    const started = Date.now();
    const find = () => scroller.current?.querySelector<HTMLElement>(`[data-anchor="${CSS.escape(id)}"]`);
    const go = () => {
      const el = scroller.current;
      if (!el) return;
      const n = find();
      // Old turns mount in the background just after opening the thread.
      if (!n) { if (Date.now() - started < 5000) setTimeout(go, 100); return; }
      pinned.current = false;
      chasing.current = false;
      const mine = Date.now();
      touched.current = mine;
      const gap = () => n.getBoundingClientRect().top - el.getBoundingClientRect().top - 48;
      const glide = !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      const far = el.clientHeight;
      if (glide && Math.abs(gap()) > far) el.scrollTop += gap() - Math.sign(gap()) * far;
      // Stepped here and not by the browser, whose glide is too short to follow.
      // The target is measured on each step, and any gesture of the user ends it.
      const whole = gap(), begun = performance.now();
      const step = (now: number) => {
        if (touched.current !== mine || !n.isConnected) return;
        const p = glide ? Math.min(1, Math.max(0, (now - begun) / 520)) : 1;
        const left = p < 0.5 ? 1 - 4 * p ** 3 : 4 * (1 - p) ** 3;
        el.scrollTop += gap() - whole * left;
        if (p < 1) requestAnimationFrame(step);
      };
      requestAnimationFrame(step);
      n.classList.remove("index-landed");
      void n.offsetWidth;
      n.classList.add("index-landed");
      setTimeout(() => n.classList.remove("index-landed"), 1900);
    };
    go();
  }, []);
  return { scroller, onScroll, follow, jump, away };
}

// JumpChip floats over the edge it leads to: the bottom one of the scroller
// right before it, or the top one of the scroller right after it.
function JumpChip({ edge, shown, label, icon, onClick }: { edge: "top" | "bottom"; shown: boolean; label: string; icon: typeof ArrowDown; onClick: () => void }) {
  return (
    <div className="relative h-0">
      <button type="button" onClick={onClick} aria-label={label} aria-hidden={!shown} tabIndex={shown ? 0 : -1}
        className={`absolute ${edge === "top" ? "top-2" : "bottom-3"} left-1/2 z-30 inline-flex -translate-x-1/2 items-center gap-1.5 transition-[translate,opacity] duration-200 ease-out ${shown ? "translate-y-0 opacity-100" : `pointer-events-none opacity-0 ${edge === "top" ? "-translate-y-4" : "translate-y-4"}`} rounded-full border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-600 shadow-md hover:bg-slate-50 hover:text-slate-900 dark:border-border-strong dark:bg-surface dark:text-text-secondary dark:hover:bg-raised dark:hover:text-white`}>
        <Icon icon={icon} className="size-3.5" />{label}
      </button>
    </div>
  );
}

// ToEnd is the floating "Ir al final" button.
export function ToEnd({ away, follow }: { away: boolean; follow: (smooth?: boolean) => void }) {
  return <JumpChip edge="bottom" shown={away} label="Ir al final" icon={ArrowDown} onClick={() => follow(true)} />;
}

// ToTop is the floating "Volver arriba" button, shown past one whole screen of
// scroll. From far away it jumps near the top first, so the glide stays short.
export function ToTop({ scroller }: { scroller: HTMLElement | null }) {
  const [deep, setDeep] = useState(false);
  const stop = useRef<(() => void) | null>(null);
  useEffect(() => {
    if (!scroller) return;
    const update = () => setDeep(scroller.scrollTop > scroller.clientHeight);
    update();
    scroller.addEventListener("scroll", update, { passive: true });
    return () => { stop.current?.(); scroller.removeEventListener("scroll", update); };
  }, [scroller]);
  const top = () => {
    if (!scroller) return;
    stop.current?.();
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) { scroller.scrollTop = 0; return; }
    const from = Math.min(scroller.scrollTop, scroller.clientHeight);
    scroller.scrollTop = from;
    const begun = performance.now();
    let frame = 0;
    const step = (now: number) => {
      const p = Math.min(1, Math.max(0, (now - begun) / 300));
      scroller.scrollTop = from * (1 - p) ** 3;
      if (p < 1) frame = requestAnimationFrame(step); else stop.current?.();
    };
    // Any gesture of the user ends the glide.
    const gestures = ["wheel", "touchstart", "pointerdown", "keydown"];
    stop.current = () => {
      cancelAnimationFrame(frame);
      for (const g of gestures) scroller.removeEventListener(g, stop.current!);
      stop.current = null;
    };
    for (const g of gestures) scroller.addEventListener(g, stop.current, { passive: true });
    frame = requestAnimationFrame(step);
  };
  return <JumpChip edge="top" shown={deep} label="Volver arriba" icon={ArrowUp} onClick={top} />;
}
