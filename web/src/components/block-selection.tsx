import { useCallback, useEffect, useRef, useState, type MouseEvent, type PointerEvent, type ReactNode, type RefObject } from "react";

// Selecting whole blocks of a text: the plan and the documents share it. A
// drag takes every block it crosses, a click one block or the section of a
// heading, and Shift or Ctrl adds or removes more. Each view numbers its blocks
// its own way: lines of the source in a plan, order in a document.

export type BlockRange = { start: number; end: number };
export type Block = BlockRange & { el: HTMLElement };
export type OverlayBox = { top: number; height: number };

const INTERACTIVE_SELECTOR = 'input, button, a, summary, [role="button"]';
const interactive = (target: EventTarget) => target instanceof Element && !!target.closest(INTERACTIVE_SELECTOR);

function mergeRanges(ranges: BlockRange[], add: BlockRange): BlockRange[] {
  const sorted = [...ranges, add].sort((a, b) => a.start - b.start || a.end - b.end);
  const out: BlockRange[] = [];
  for (const { start, end } of sorted) {
    const prev = out[out.length - 1];
    if (prev && start <= prev.end + 1) prev.end = Math.max(prev.end, end);
    else out.push({ start, end });
  }
  return out;
}

function subtractRange(ranges: BlockRange[], sub: BlockRange): BlockRange[] {
  const out: BlockRange[] = [];
  for (const r of ranges) {
    if (r.end < sub.start || r.start > sub.end) { out.push(r); continue; }
    if (r.start < sub.start) out.push({ start: r.start, end: sub.start - 1 });
    if (r.end > sub.end) out.push({ start: sub.end + 1, end: r.end });
  }
  return out;
}

function isCovered(ranges: BlockRange[], target: BlockRange): boolean {
  return ranges.some(r => r.start <= target.start && r.end >= target.end);
}

export function rangeBox(root: HTMLElement, blocks: Block[], range: BlockRange): OverlayBox | null {
  let minTop = Infinity, maxBottom = -Infinity;
  for (const { el, start, end } of blocks) {
    if (end < range.start || start > range.end) continue;
    const r = el.getBoundingClientRect();
    if (r.height === 0) continue;
    if (r.top < minTop) minTop = r.top;
    if (r.bottom > maxBottom) maxBottom = r.bottom;
  }
  if (!isFinite(minTop) || !isFinite(maxBottom)) return null;
  return { top: minTop - root.getBoundingClientRect().top - 3, height: Math.max(22, maxBottom - minTop + 6) };
}

// The innermost block under the pointer, or the nearest one while it is within
// the text, so the gaps between blocks are not dead.
function blockAt(blocks: Block[], target: EventTarget, clientY: number): Block | null {
  if (target instanceof Node) {
    const inside = blocks.filter(b => b.el.contains(target)).at(-1);
    if (inside) return inside;
  }
  let minTop = Infinity, maxBottom = -Infinity;
  let best: Block | null = null;
  let bestDist = Infinity;
  for (const b of blocks) {
    const r = b.el.getBoundingClientRect();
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

function rangeInYBand(blocks: Block[], y1: number, y2: number): BlockRange | null {
  const top = Math.min(y1, y2), bottom = Math.max(y1, y2);
  let start = Infinity, end = -Infinity;
  for (const b of blocks) {
    const r = b.el.getBoundingClientRect();
    if (r.height === 0 || r.bottom < top || r.top > bottom) continue;
    if (b.start < start) start = b.start;
    if (b.end > end) end = b.end;
  }
  return isFinite(start) && isFinite(end) ? { start, end } : null;
}

type Drag = {
  anchorBlock: BlockRange | null;
  anchorClick: BlockRange | null;
  baseRanges: BlockRange[];
  additive: boolean;
  current: BlockRange | null;
  startX: number;
  startY: number;
  moved: boolean;
};

export function useBlockSelection({ root, enabled, version, blocks, section, touchAdds = false, onStart, onSelect }: {
  // The positioned element the overlay is drawn in.
  root: RefObject<HTMLElement | null>;
  enabled: boolean;
  // Changes with the text, to measure the highlight again.
  version?: unknown;
  blocks: (root: HTMLElement) => Block[];
  // What a click on a block takes: for a heading, its whole section.
  section: (block: Block) => BlockRange;
  // There is no Shift on a phone: each tap adds or removes a block.
  touchAdds?: boolean;
  onStart?: () => void;
  onSelect: (ranges: BlockRange[]) => void;
}) {
  const [ranges, setRanges] = useState<BlockRange[]>([]);
  const [boxes, setBoxes] = useState<OverlayBox[]>([]);
  const [hoverBox, setHoverBox] = useState<OverlayBox | null>(null);
  const dragRef = useRef<Drag | null>(null);
  const read = useRef(blocks);
  read.current = blocks;

  const syncBoxes = useCallback((next: BlockRange[]) => {
    const host = root.current;
    if (!host || !next.length) { setBoxes([]); return; }
    const all = read.current(host);
    setBoxes(next.map(r => rangeBox(host, all, r)).filter((b): b is OverlayBox => b !== null));
  }, [root]);

  const clear = useCallback(() => {
    dragRef.current = null;
    setRanges([]);
    setBoxes([]);
    setHoverBox(null);
  }, []);

  // Recalculate highlight boxes when the panel resizes or the content changes.
  useEffect(() => {
    if (!ranges.length || !root.current) return;
    syncBoxes(ranges);
    const observer = new ResizeObserver(() => syncBoxes(ranges));
    observer.observe(root.current);
    return () => observer.disconnect();
  }, [ranges, version, syncBoxes, root]);

  const getRect = useCallback(() => {
    if (!root.current) return null;
    const els = Array.from(root.current.querySelectorAll<HTMLElement>("[data-block-overlay]"));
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
  }, [root]);

  const onMouseMove = (e: MouseEvent<HTMLElement>) => {
    if (!enabled || dragRef.current || !root.current) return;
    if (interactive(e.target)) { setHoverBox(null); return; }
    const all = blocks(root.current);
    const target = blockAt(all, e.target, e.clientY);
    setHoverBox(target && rangeBox(root.current, all, target));
  };

  const onPointerDown = (e: PointerEvent<HTMLElement>) => {
    if (!enabled || e.button !== 0 || !root.current) return;
    // Keep interactive elements (checkboxes, links, copy buttons) working normally.
    if (interactive(e.target)) return;
    const target = blockAt(blocks(root.current), e.target, e.clientY);
    const touch = e.pointerType === "touch";
    if (!touch) {
      e.preventDefault();
      onStart?.();
      e.currentTarget.setPointerCapture(e.pointerId);
    }
    const additive = e.shiftKey || e.metaKey || e.ctrlKey || (touch && touchAdds);
    const baseRanges = additive ? ranges : [];
    const anchorBlock = target ? { start: target.start, end: target.end } : null;
    const taken = target && section(target);
    dragRef.current = {
      anchorBlock,
      anchorClick: taken && { start: taken.start, end: taken.end },
      baseRanges,
      additive,
      current: anchorBlock,
      startX: e.clientX,
      startY: e.clientY,
      moved: false,
    };
    if (!touch && anchorBlock) syncBoxes(additive ? mergeRanges(baseRanges, anchorBlock) : [anchorBlock]);
  };

  const onPointerMove = (e: PointerEvent<HTMLElement>) => {
    const drag = dragRef.current;
    if (!drag || !root.current) return;
    // A finger scrolls the text.
    if (e.pointerType === "touch") {
      if (Math.hypot(e.clientX - drag.startX, e.clientY - drag.startY) > 10) drag.moved = true;
      return;
    }
    if (!drag.moved && Math.hypot(e.clientX - drag.startX, e.clientY - drag.startY) < 4) return;
    drag.moved = true;
    const band = rangeInYBand(blocks(root.current), drag.startY, e.clientY);
    drag.current = band && drag.anchorBlock
      ? { start: Math.min(drag.anchorBlock.start, band.start), end: Math.max(drag.anchorBlock.end, band.end) }
      : band ?? drag.anchorBlock;
    syncBoxes(drag.current ? (drag.additive ? mergeRanges(drag.baseRanges, drag.current) : [drag.current]) : drag.baseRanges);
    setHoverBox(null);
  };

  const onPointerUp = (e: PointerEvent<HTMLElement>) => {
    const drag = dragRef.current;
    if (!drag || !root.current) return;
    dragRef.current = null;
    if (e.pointerType !== "touch" && e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    if (e.pointerType === "touch" && drag.moved) return;

    let next: BlockRange[];
    if (drag.moved) {
      next = drag.current
        ? (drag.additive ? mergeRanges(drag.baseRanges, drag.current) : [drag.current])
        : drag.baseRanges;
    } else if (!drag.anchorClick) {
      next = [];
    } else if (drag.additive) {
      next = isCovered(drag.baseRanges, drag.anchorClick)
        ? subtractRange(drag.baseRanges, drag.anchorClick)
        : mergeRanges(drag.baseRanges, drag.anchorClick);
    } else {
      const onlyThis = ranges.length === 1
        && ranges[0].start === drag.anchorClick.start
        && ranges[0].end === drag.anchorClick.end;
      next = onlyThis ? [] : [drag.anchorClick];
    }
    setRanges(next);
    syncBoxes(next);
    onSelect(next);
  };

  const handlers = {
    onMouseMove,
    onMouseLeave: () => { if (!dragRef.current) setHoverBox(null); },
    onPointerDown,
    onPointerMove,
    onPointerUp,
    onPointerCancel: () => { dragRef.current = null; syncBoxes(ranges); },
  };

  const overlay: ReactNode = enabled && <>
    {hoverBox && (
      <div aria-hidden="true" style={{ top: hoverBox.top, height: hoverBox.height }}
        className="pointer-events-none absolute left-1 right-1 z-10 rounded-md bg-slate-900/[0.03] dark:bg-white/[0.04]" />
    )}
    {boxes.map((b, i) => (
      <div key={i} data-block-overlay aria-hidden="true" style={{ top: b.top, height: b.height }}
        className="pointer-events-none absolute left-1 right-1 z-10 rounded-r-md border-l-2 border-accent-mark/70 bg-accent-mark/[0.08]" />
    ))}
  </>;

  return { ranges, clear, getRect, handlers, overlay };
}
