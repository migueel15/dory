import { useEffect, useRef, useState } from "react";

// How text being written appears, as in Claude: it is revealed at a steady
// pace instead of in bursts, and each new word fades in.

const FADE_MS = 500;

// ~30 fps: revealing text a little less often is imperceptible and saves half
// the renders of the whole conversation while a reply streams.
const FRAME_MS = 33;

export interface SmoothTextScheduler {
  now: () => number;
  requestFrame: (cb: (now: number) => void) => number;
  cancelFrame: (id: number) => void;
}

const defaultScheduler: SmoothTextScheduler = {
  now: () => performance.now(),
  requestFrame: (cb) => requestAnimationFrame(cb),
  cancelFrame: (id) => cancelAnimationFrame(id),
};

// Pure loop controller so the timing behavior can be tested without a DOM.
export function createSmoothTextController(
  initialLength: number,
  onShown: (shown: number) => void,
  scheduler: SmoothTextScheduler = defaultScheduler,
) {
  let shown = initialLength;
  let targetLength = initialLength;
  let frame = 0;

  const cancel = () => {
    if (frame) {
      scheduler.cancelFrame(frame);
      frame = 0;
    }
  };

  const update = (nextLength: number, streaming: boolean) => {
    targetLength = nextLength;
    if (!streaming) {
      cancel();
      shown = nextLength;
      onShown(nextLength);
      return;
    }
    if (nextLength < shown) {
      shown = nextLength;
      onShown(nextLength);
    }
    if (targetLength <= shown) return;
    // A new chunk of text arrived while the loop runs: it reads targetLength.
    if (frame) return;
    let last = scheduler.now();
    const tick = (now: number) => {
      frame = 0;
      const backlog = targetLength - shown;
      if (backlog <= 0) return;
      if (now - last < FRAME_MS) {
        frame = scheduler.requestFrame(tick);
        return;
      }
      // Faster when far behind, never slower than ~60 characters a second.
      const next = Math.min(
        targetLength,
        shown + Math.max(1, Math.round(((now - last) / 1000) * Math.max(60, backlog * 3))),
      );
      last = now;
      shown = next;
      onShown(next);
      if (next < targetLength) frame = scheduler.requestFrame(tick);
    };
    frame = scheduler.requestFrame(tick);
  };

  return { update, cancel, isRunning: () => frame !== 0 };
}

// useSmoothText reveals text that grows while streaming at a pace that keeps
// up with what arrived; once the stream ends the rest shows at once. The loop
// stops as soon as it caught up and restarts only when more text arrives.
export function useSmoothText(text: string, streaming: boolean): string {
  const [shown, setShown] = useState(text.length);
  const controllerRef = useRef<ReturnType<typeof createSmoothTextController> | null>(null);
  if (!controllerRef.current) {
    controllerRef.current = createSmoothTextController(text.length, setShown);
  }
  useEffect(() => {
    controllerRef.current!.update(text.length, streaming);
  }, [text, streaming]);
  // Cancel only on unmount; resetting frame lets StrictMode remounts restart.
  useEffect(() => () => { controllerRef.current?.cancel(); }, []);
  return streaming ? text.slice(0, shown) : text;
}

type Node = { type: string; value?: string; tagName?: string; properties?: Record<string, unknown>; children?: Node[] };

// rehypeFade wraps the words that appeared in the last moments in spans that
// fade in. seen keeps when each word (by position) first showed; a span's
// animation starts in the past by its age, so a word re-rendered mid-fade
// continues where it was instead of starting again.
export function rehypeFade(seen: number[], skipInitial?: { current: boolean }) {
  return () => (tree: Node) => {
    const now = performance.now();
    const skip = skipInitial?.current ?? false;
    let word = 0;
    const walk = (node: Node) => {
      if (!node.children) return;
      const out: Node[] = [];
      for (const child of node.children) {
        if (child.type === "text" && child.value) {
          for (const part of child.value.split(/(\s+)/)) {
            if (!part.trim()) { if (part) out.push({ type: "text", value: part }); continue; }
            const first = seen[word] ??= skip ? -FADE_MS : now;
            const age = now - first;
            word++;
            out.push(age >= FADE_MS ? { type: "text", value: part }
              : { type: "element", tagName: "span", properties: { className: ["word-in"], style: `animation-delay:-${Math.round(age)}ms` }, children: [{ type: "text", value: part }] });
          }
          continue;
        }
        // Code blocks and formulas keep their own layout.
        const cls = child.properties?.className;
        if (child.tagName !== "pre" && !(Array.isArray(cls) && cls.some((c) => String(c).startsWith("katex")))) walk(child);
        out.push(child);
      }
      node.children = out;
    };
    walk(tree);
    if (skip && skipInitial) skipInitial.current = false;
  };
}
