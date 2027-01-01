import { Chunk } from "@codemirror/merge";
import { Text } from "@codemirror/state";
import type { Element, Root } from "hast";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Plan } from "../api/client";
import { emitPlanSelection } from "../features/chat/quote-selection";
import { internalImage } from "../lib/image-source";
import { defaultUrlTransform, ReferenceMarkdown } from "./markdown";
import { ImageOrigin } from "./refs";

const sourceText = (body: string) => Text.of(body.split("\n"));

// Keep Markdown positions on the rendered blocks for citations and following.
function sourceBlocks(source: Text) {
  return () => (tree: Root) => {
    function visit(parent: Root | Element) {
      parent.children.forEach((node, i) => {
        if (node.type !== "element") return;
        const { position, tagName } = node;
        if (position && /^(h[1-6]|p|li|tr|pre|hr)$/.test(tagName)) {
          const attrs = { "data-plan-start": position.start.line, "data-plan-end": position.end.line };
          // CodeBlock replaces <pre> with its own UI, including visual diagrams.
          if (tagName === "pre") {
            const first = attrs["data-plan-start"];
            const fenced = /^\s*(?:```|~~~)/.test(source.line(first).text);
            parent.children[i] = { type: "element", tagName: "div",
              properties: { ...attrs, "data-plan-code": first + Number(fenced) }, children: [node] };
            return;
          }
          Object.assign(node.properties, attrs);
          if (tagName === "li" && node.properties.className?.toString() === "task-list-item") {
            const item = source.line(position.start.line);
            const marker = /^[> \t]*(?:[-+*]|\d+[.)])\s+\[[ xX]\]/.exec(item.text);
            const head = node.children.find(n => n.type === "element");
            const input = head?.tagName === "p" ? head.children[0] : head;
            if (marker && input?.type === "element" && input.tagName === "input") {
              input.properties["data-check-at"] = item.from + marker[0].length - 2;
              input.properties["aria-label"] = item.text.slice(marker[0].length).trim() || "Tarea";
            }
          }
        }
        visit(node);
      });
    }
    visit(tree);
  };
}

type LineRange = { start: number; end: number };
type OverlayBox = { top: number; height: number };

const INTERACTIVE_SELECTOR = 'input, button, a, summary, [role="button"]';

function mergeRanges(ranges: LineRange[], add: LineRange): LineRange[] {
  const sorted = [...ranges, add].sort((a, b) => a.start - b.start || a.end - b.end);
  const out: LineRange[] = [];
  for (const r of sorted) {
    const prev = out[out.length - 1];
    if (prev && r.start <= prev.end + 1) prev.end = Math.max(prev.end, r.end);
    else out.push({ ...r });
  }
  return out;
}

function subtractRange(ranges: LineRange[], sub: LineRange): LineRange[] {
  const out: LineRange[] = [];
  for (const r of ranges) {
    if (r.end < sub.start || r.start > sub.end) { out.push(r); continue; }
    if (r.start < sub.start) out.push({ start: r.start, end: sub.start - 1 });
    if (r.end > sub.end) out.push({ start: sub.end + 1, end: r.end });
  }
  return out;
}

function isCovered(ranges: LineRange[], target: LineRange): boolean {
  return ranges.some(r => r.start <= target.start && r.end >= target.end);
}

function sectionEndLine(source: Text, startLine: number): number {
  const line = source.line(Math.min(Math.max(1, startLine), source.lines)).text;
  const match = /^(#{1,6})\s/.exec(line);
  if (!match) return startLine;
  const level = match[1].length;
  for (let n = startLine + 1; n <= source.lines; n++) {
    const next = /^(#{1,6})\s/.exec(source.line(n).text);
    if (next && next[1].length <= level) return n - 1;
  }
  return source.lines;
}

function linesText(source: Text, start: number, end: number): string {
  const from = source.line(Math.min(Math.max(1, start), source.lines)).from;
  const to = source.line(Math.min(Math.max(1, end), source.lines)).to;
  return source.sliceString(from, to).trim();
}

function formatOrigin(revision: number, ranges: LineRange[]): string {
  if (ranges.length === 1) {
    const { start, end } = ranges[0];
    return `Plan · revisión ${revision} · ${start === end ? `línea ${start}` : `líneas ${start}–${end}`}`;
  }
  return `Plan · revisión ${revision} · líneas ${ranges.map(r => r.start === r.end ? `${r.start}` : `${r.start}–${r.end}`).join(", ")}`;
}

function rangeBox(root: HTMLElement, range: LineRange): OverlayBox | null {
  const rootRect = root.getBoundingClientRect();
  const blocks = Array.from(root.querySelectorAll<HTMLElement>("[data-plan-start]"));
  let minTop = Infinity, maxBottom = -Infinity;
  for (const b of blocks) {
    const s = Number(b.dataset.planStart), e = Number(b.dataset.planEnd);
    if (e >= range.start && s <= range.end) {
      const r = b.getBoundingClientRect();
      if (r.height === 0) continue;
      if (r.top < minTop) minTop = r.top;
      if (r.bottom > maxBottom) maxBottom = r.bottom;
    }
  }
  if (!isFinite(minTop) || !isFinite(maxBottom)) return null;
  return { top: minTop - rootRect.top - 3, height: Math.max(22, maxBottom - minTop + 6) };
}

// Nearest block when clientY is within the document's vertical span (no dead gaps between blocks).
function blockNearestInSpan(root: HTMLElement, clientY: number): HTMLElement | null {
  const blocks = Array.from(root.querySelectorAll<HTMLElement>("[data-plan-start]"));
  let minTop = Infinity, maxBottom = -Infinity;
  let best: HTMLElement | null = null;
  let bestDist = Infinity;
  for (const b of blocks) {
    const r = b.getBoundingClientRect();
    if (r.height === 0) continue;
    if (r.top < minTop) minTop = r.top;
    if (r.bottom > maxBottom) maxBottom = r.bottom;
    if (clientY >= r.top && clientY <= r.bottom) {
      best = b;
      bestDist = 0;
    } else if (bestDist > 0) {
      const dist = Math.min(Math.abs(clientY - r.top), Math.abs(clientY - r.bottom));
      if (dist < bestDist) { bestDist = dist; best = b; }
    }
  }
  if (!best || clientY < minTop - 8 || clientY > maxBottom + 8) return null;
  return best;
}

function rangeInYBand(root: HTMLElement, y1: number, y2: number): LineRange | null {
  const top = Math.min(y1, y2), bottom = Math.max(y1, y2);
  const blocks = Array.from(root.querySelectorAll<HTMLElement>("[data-plan-start]"));
  let start = Infinity, end = -Infinity;
  for (const b of blocks) {
    const r = b.getBoundingClientRect();
    if (r.height === 0 || r.bottom < top || r.top > bottom) continue;
    const s = Number(b.dataset.planStart), e = Number(b.dataset.planEnd);
    if (s < start) start = s;
    if (e > end) end = e;
  }
  return isFinite(start) && isFinite(end) ? { start, end } : null;
}

export const PlanReader = memo(function PlanReader({ plan, threadId, following, selectable = false, onCheck }: {
  plan: Plan; threadId?: string; following: boolean; selectable?: boolean; onCheck?: (change: { plan: Plan; at: number }) => void;
}) {
  const root = useRef<HTMLDivElement>(null);
  const source = useMemo(() => sourceText(plan.body_md), [plan.body_md]);
  const plugins = useMemo(() => [sourceBlocks(source)], [source]);
  const imageOrigin = useMemo(() => ({ thread: threadId }), [threadId]);
  const planRef = useRef(plan);
  planRef.current = plan;
  const onCheckRef = useRef(onCheck);
  onCheckRef.current = onCheck;

  // Keep components stable so toggling Follow or other header buttons never remounts diagrams.
  const components = useMemo(() => ({
    input: ({ node, ...props }: React.InputHTMLAttributes<HTMLInputElement> & { node?: Element }) => {
      const at = node?.properties?.["data-check-at"];
      return <input {...props} className="enabled:cursor-pointer" disabled={!onCheckRef.current || typeof at !== "number"}
        onChange={() => { if (typeof at === "number") onCheckRef.current?.({ plan: planRef.current, at }); }} />;
    },
  }), []);

  const [ranges, setRanges] = useState<LineRange[]>([]);
  const [boxes, setBoxes] = useState<OverlayBox[]>([]);
  const [hoverBox, setHoverBox] = useState<OverlayBox | null>(null);
  const dragRef = useRef<{
    anchorBlock: LineRange | null;
    anchorClick: LineRange | null;
    baseRanges: LineRange[];
    additive: boolean;
    currentDrag: LineRange | null;
    startX: number;
    startY: number;
    moved: boolean;
  } | null>(null);

  const syncBoxes = useCallback((nextRanges: LineRange[]) => {
    if (!root.current || !nextRanges.length) { setBoxes([]); return; }
    setBoxes(nextRanges.map(r => rangeBox(root.current!, r)).filter((b): b is OverlayBox => b !== null));
  }, []);

  // Recalculate highlight boxes when the panel resizes or the plan content changes.
  useEffect(() => {
    if (!ranges.length || !root.current) return;
    syncBoxes(ranges);
    const observer = new ResizeObserver(() => syncBoxes(ranges));
    observer.observe(root.current);
    return () => observer.disconnect();
  }, [ranges, plan.body_md, syncBoxes]);

  // Clear selection on a click/tap outside the plan and quote UI (never on touch scroll).
  useEffect(() => {
    if (!ranges.length) return;
    let start: { x: number; y: number } | null = null;
    const isInside = (target: EventTarget | null) =>
      target instanceof Element && (!!target.closest("[data-quote-ui]") || !!target.closest("[data-plan-handle]") || !!root.current?.contains(target));
    const onDown = (e: PointerEvent) => {
      if (e.button === 2 || isInside(e.target)) return;
      if (e.pointerType === "touch") { start = { x: e.clientX, y: e.clientY }; return; }
      setRanges([]);
      setBoxes([]);
    };
    const onUp = (e: PointerEvent) => {
      if (!start) return;
      const moved = Math.hypot(e.clientX - start.x, e.clientY - start.y) > 8;
      start = null;
      if (!moved) { setRanges([]); setBoxes([]); }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.isComposing && !e.defaultPrevented) {
        setRanges([]);
        setBoxes([]);
      }
    };
    document.addEventListener("pointerdown", onDown, true);
    document.addEventListener("pointerup", onUp, true);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onDown, true);
      document.removeEventListener("pointerup", onUp, true);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [ranges.length]);

  const previous = useRef(source);
  useEffect(() => {
    const before = previous.current;
    previous.current = source;
    if (source === before || !root.current || !before.length || plan.author !== "agent") return;
    const blocks = Array.from(root.current.querySelectorAll<HTMLElement>("[data-plan-start]"));
    const marked = new Set<HTMLElement>();
    for (const chunk of Chunk.build(before, source)) {
      const first = source.lineAt(Math.min(chunk.fromB, source.length)).number;
      const last = source.lineAt(Math.min(chunk.endB, source.length)).number;
      const hits = blocks.filter(b => Number(b.dataset.planEnd) >= first && Number(b.dataset.planStart) <= last);
      if (!hits.length) {
        const next = blocks.find(b => Number(b.dataset.planStart) >= first) ?? blocks.at(-1);
        if (next) marked.add(next);
      }
      // Children follow their parent in document order.
      hits.forEach((b, i) => { if (!b.contains(hits[i + 1] ?? null)) marked.add(b); });
    }
    const frame = requestAnimationFrame(() => {
      for (const b of marked) b.classList.add("plan-changed");
      if (following && !document.getSelection()?.toString()) {
        marked.values().next().value?.scrollIntoView({ block: "nearest", behavior: "smooth" });
      }
    });
    return () => {
      cancelAnimationFrame(frame);
      for (const b of marked) b.classList.remove("plan-changed");
    };
  }, [source, following, plan.author]);

  const getSelectionRect = useCallback(() => {
    if (!root.current) return null;
    const els = Array.from(root.current.querySelectorAll<HTMLElement>("[data-plan-overlay]"));
    if (!els.length) return root.current.getBoundingClientRect();
    let top = Infinity, bottom = -Infinity, left = Infinity, right = -Infinity;
    for (const el of els) {
      const r = el.getBoundingClientRect();
      if (r.top < top) top = r.top;
      if (r.bottom > bottom) bottom = r.bottom;
      if (r.left < left) left = r.left;
      if (r.right > right) right = r.right;
    }
    return new DOMRect(left, top, right - left, bottom - top);
  }, []);

  const emitRanges = useCallback((nextRanges: LineRange[]) => {
    if (!nextRanges.length) return;
    const text = nextRanges.map(r => linesText(source, r.start, r.end)).filter(Boolean).join("\n\n…\n\n");
    if (!text) return;
    const origin = formatOrigin(plan.revision, nextRanges);
    requestAnimationFrame(() => {
      emitPlanSelection({ text, origin, getRect: getSelectionRect });
    });
  }, [source, plan.revision, getSelectionRect]);

  const onMouseMove = useCallback((e: React.MouseEvent<HTMLDivElement>) => {
    if (!selectable || dragRef.current || !root.current) return;
    if (e.target instanceof Element && e.target.closest(INTERACTIVE_SELECTOR)) { setHoverBox(null); return; }
    const target = (e.target instanceof Element ? e.target.closest<HTMLElement>("[data-plan-start]") : null)
      ?? blockNearestInSpan(root.current, e.clientY);
    if (!target) { setHoverBox(null); return; }
    const start = Number(target.dataset.planStart);
    const end = Number(target.dataset.planEnd);
    setHoverBox(rangeBox(root.current, { start, end }));
  }, [selectable]);

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!selectable || e.button !== 0 || !root.current) return;
    // Keep interactive Markdown elements (checkboxes, links, copy buttons) working normally.
    if (e.target instanceof Element && e.target.closest(INTERACTIVE_SELECTOR)) return;
    const target = (e.target instanceof Element ? e.target.closest<HTMLElement>("[data-plan-start]") : null)
      ?? blockNearestInSpan(root.current, e.clientY);
    if (e.pointerType !== "touch") {
      e.preventDefault();
      root.current.focus({ preventScroll: true });
      e.currentTarget.setPointerCapture(e.pointerId);
    }
    const additive = e.shiftKey || e.metaKey || e.ctrlKey;
    const baseRanges = additive ? ranges : [];
    const anchorBlock = target ? { start: Number(target.dataset.planStart), end: Number(target.dataset.planEnd) } : null;
    const anchorClick = target && anchorBlock
      ? { start: anchorBlock.start, end: /^H[1-6]$/.test(target.tagName) ? sectionEndLine(source, anchorBlock.start) : anchorBlock.end }
      : null;
    dragRef.current = {
      anchorBlock,
      anchorClick,
      baseRanges,
      additive,
      currentDrag: anchorBlock,
      startX: e.clientX,
      startY: e.clientY,
      moved: false,
    };
    if (e.pointerType !== "touch" && anchorBlock) {
      syncBoxes(additive ? mergeRanges(baseRanges, anchorBlock) : [anchorBlock]);
    }
  };

  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || !root.current) return;
    if (e.pointerType === "touch") {
      if (Math.hypot(e.clientX - drag.startX, e.clientY - drag.startY) > 10) drag.moved = true;
      return;
    }
    if (!drag.moved && Math.hypot(e.clientX - drag.startX, e.clientY - drag.startY) < 4) return;
    drag.moved = true;
    const band = rangeInYBand(root.current, drag.startY, e.clientY);
    const nextDrag = band && drag.anchorBlock
      ? { start: Math.min(drag.anchorBlock.start, band.start), end: Math.max(drag.anchorBlock.end, band.end) }
      : band ?? drag.anchorBlock;
    drag.currentDrag = nextDrag;
    const preview = nextDrag ? (drag.additive ? mergeRanges(drag.baseRanges, nextDrag) : [nextDrag]) : drag.baseRanges;
    syncBoxes(preview);
    setHoverBox(null);
  };

  const onPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || !root.current) return;
    dragRef.current = null;
    if (e.pointerType !== "touch" && e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    if (e.pointerType === "touch" && drag.moved) return;

    let nextRanges: LineRange[];
    if (drag.moved) {
      nextRanges = drag.currentDrag
        ? (drag.additive ? mergeRanges(drag.baseRanges, drag.currentDrag) : [drag.currentDrag])
        : drag.baseRanges;
    } else if (!drag.anchorClick) {
      nextRanges = [];
    } else if (drag.additive) {
      nextRanges = isCovered(drag.baseRanges, drag.anchorClick)
        ? subtractRange(drag.baseRanges, drag.anchorClick)
        : mergeRanges(drag.baseRanges, drag.anchorClick);
    } else {
      const onlyThis = ranges.length === 1
        && ranges[0].start === drag.anchorClick.start
        && ranges[0].end === drag.anchorClick.end;
      nextRanges = onlyThis ? [] : [drag.anchorClick];
    }
    setRanges(nextRanges);
    syncBoxes(nextRanges);
    if (nextRanges.length) {
      root.current.focus({ preventScroll: true });
      emitRanges(nextRanges);
    } else {
      emitPlanSelection({ text: "", origin: "", getRect: () => null });
    }
  };

  const onContextMenu = useCallback((e: React.MouseEvent<HTMLDivElement>) => {
    if (!selectable || !ranges.length) return;
    e.preventDefault();
    root.current?.focus({ preventScroll: true });
    emitRanges(ranges);
  }, [selectable, ranges, emitRanges]);

  return <div
    data-plan-handle={selectable ? "" : undefined}
    onMouseMove={onMouseMove}
    onContextMenu={onContextMenu}
    onMouseLeave={() => { if (!dragRef.current) setHoverBox(null); }}
    onPointerDown={onPointerDown}
    onPointerMove={onPointerMove}
    onPointerUp={onPointerUp}
    onPointerCancel={() => { dragRef.current = null; syncBoxes(ranges); }}
    className={`flex min-h-full w-full min-w-0 flex-1 flex-col overflow-x-hidden ${selectable ? "cursor-pointer select-none" : ""}`}>
    <div ref={root} data-plan-revision={plan.revision} data-panel-focus tabIndex={-1}
      className="relative mx-auto w-full min-w-0 max-w-[80ch] flex-1 px-3 py-3 focus:outline-none [&_[data-plan-start]]:scroll-mt-24">
      {selectable && hoverBox && (
        <div aria-hidden="true" style={{ top: hoverBox.top, height: hoverBox.height }}
          className="pointer-events-none absolute left-1 right-1 z-10 rounded-md bg-slate-900/[0.03] dark:bg-white/[0.04]" />
      )}
      {selectable && boxes.map((b, i) => (
        <div key={i} data-plan-overlay aria-hidden="true" style={{ top: b.top, height: b.height }}
          className="pointer-events-none absolute left-1 right-1 z-10 rounded-r-md border-l-2 border-accent-mark/70 bg-accent-mark/[0.08]" />
      ))}
      <ImageOrigin.Provider value={imageOrigin}>
        <ReferenceMarkdown rehypePlugins={plugins} urlTransform={planUrl} components={components}>{plan.body_md}</ReferenceMarkdown>
      </ImageOrigin.Provider>
    </div>
  </div>;
});

const planUrl = (url: string, key: string) => key === "src" && internalImage.test(url) ? url : defaultUrlTransform(url);
