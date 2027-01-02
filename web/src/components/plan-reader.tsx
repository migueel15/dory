import { Chunk } from "@codemirror/merge";
import { Text } from "@codemirror/state";
import type { Element, Root } from "hast";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Plan } from "../api/client";
import { emitPlanSelection } from "../features/chat/quote-selection";
import { internalImage } from "../lib/image-source";
import { defaultUrlTransform, ReferenceMarkdown } from "./markdown";
import { ImageOrigin } from "./refs";
import { useBlockSelection, type BlockRange } from "./block-selection";

const planBlocks = (root: HTMLElement) => Array.from(root.querySelectorAll<HTMLElement>("[data-plan-start]"),
  el => ({ el, start: Number(el.dataset.planStart), end: Number(el.dataset.planEnd) }));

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

function formatOrigin(revision: number, ranges: BlockRange[]): string {
  if (ranges.length === 1) {
    const { start, end } = ranges[0];
    return `Plan · revisión ${revision} · ${start === end ? `línea ${start}` : `líneas ${start}–${end}`}`;
  }
  return `Plan · revisión ${revision} · líneas ${ranges.map(r => r.start === r.end ? `${r.start}` : `${r.start}–${r.end}`).join(", ")}`;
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

  const emitRanges = useCallback((next: BlockRange[], getRect: () => DOMRect | null) => {
    const text = next.map(r => linesText(source, r.start, r.end)).filter(Boolean).join("\n\n…\n\n");
    if (!text) return;
    const origin = formatOrigin(plan.revision, next);
    requestAnimationFrame(() => emitPlanSelection({ text, origin, getRect }));
  }, [source, plan.revision]);

  const { ranges, clear, getRect, handlers, overlay } = useBlockSelection({
    root, enabled: selectable, version: plan.body_md, blocks: planBlocks,
    section: (block) => /^H[1-6]$/.test(block.el.tagName)
      ? { start: block.start, end: sectionEndLine(source, block.start) } : block,
    onStart: () => root.current?.focus({ preventScroll: true }),
    onSelect: (next) => {
      if (next.length) {
        root.current?.focus({ preventScroll: true });
        emitRanges(next, getRect);
      } else {
        emitPlanSelection({ text: "", origin: "", getRect: () => null });
      }
    },
  });

  // Clear selection on a click/tap outside the plan and quote UI (never on touch scroll).
  useEffect(() => {
    if (!ranges.length) return;
    let start: { x: number; y: number } | null = null;
    const isInside = (target: EventTarget | null) =>
      target instanceof Element && (!!target.closest("[data-quote-ui]") || !!target.closest("[data-plan-handle]") || !!root.current?.contains(target));
    const onDown = (e: PointerEvent) => {
      if (e.button === 2 || isInside(e.target)) return;
      if (e.pointerType === "touch") { start = { x: e.clientX, y: e.clientY }; return; }
      clear();
    };
    const onUp = (e: PointerEvent) => {
      if (!start) return;
      const moved = Math.hypot(e.clientX - start.x, e.clientY - start.y) > 8;
      start = null;
      if (!moved) clear();
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.isComposing && !e.defaultPrevented) {
        clear();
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
  }, [ranges.length, clear]);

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

  const onContextMenu = useCallback((e: React.MouseEvent<HTMLDivElement>) => {
    if (!selectable || !ranges.length) return;
    e.preventDefault();
    root.current?.focus({ preventScroll: true });
    emitRanges(ranges, getRect);
  }, [selectable, ranges, emitRanges, getRect]);

  return <div
    data-plan-handle={selectable ? "" : undefined}
    onContextMenu={onContextMenu}
    {...handlers}
    className={`flex min-h-full w-full min-w-0 flex-1 flex-col overflow-x-hidden ${selectable ? "cursor-pointer select-none" : ""}`}>
    <div ref={root} data-plan-revision={plan.revision} data-panel-focus tabIndex={-1}
      className="relative mx-auto w-full min-w-0 max-w-[80ch] flex-1 px-3 py-3 focus:outline-none [&_[data-plan-start]]:scroll-mt-24">
      {overlay}
      <ImageOrigin.Provider value={imageOrigin}>
        <ReferenceMarkdown rehypePlugins={plugins} urlTransform={planUrl} components={components}>{plan.body_md}</ReferenceMarkdown>
      </ImageOrigin.Provider>
    </div>
  </div>;
});

const planUrl = (url: string, key: string) => key === "src" && internalImage.test(url) ? url : defaultUrlTransform(url);
