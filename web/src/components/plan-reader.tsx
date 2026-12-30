import { Chunk } from "@codemirror/merge";
import { Text } from "@codemirror/state";
import type { Element, Root } from "hast";
import { memo, useEffect, useMemo, useRef } from "react";
import type { Plan } from "../api/client";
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

export const PlanReader = memo(function PlanReader({ plan, threadId, following, onCheck }: {
  plan: Plan; threadId?: string; following: boolean; onCheck?: (change: { plan: Plan; at: number }) => void;
}) {
  const root = useRef<HTMLDivElement>(null);
  const source = useMemo(() => sourceText(plan.body_md), [plan.body_md]);
  const plugins = useMemo(() => [sourceBlocks(source)], [source]);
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

  return <div ref={root} data-plan-revision={plan.revision} data-panel-focus tabIndex={-1}
    className="mx-auto w-full min-w-0 max-w-[80ch] p-3 [&_[data-plan-start]]:scroll-mt-24">
    <ImageOrigin.Provider value={{ thread: threadId }}>
      <ReferenceMarkdown rehypePlugins={plugins} urlTransform={planUrl} components={{
        input: ({ node, ...props }) => {
          const at = node?.properties["data-check-at"];
          return <input {...props} className="enabled:cursor-pointer" disabled={!onCheck || typeof at !== "number"}
            onChange={() => { if (typeof at === "number") onCheck?.({ plan, at }); }} />;
        },
      }}>{plan.body_md}</ReferenceMarkdown>
    </ImageOrigin.Provider>
  </div>;
});

const planUrl = (url: string, key: string) => key === "src" && internalImage.test(url) ? url : defaultUrlTransform(url);
