import type { Editor } from "@tiptap/react";
import { useEffect, useRef, useState } from "react";
import type { Artifact } from "../../api/client";
import { useBlockSelection, type Block, type BlockRange } from "../../components/block-selection";
import { ZoneCommentBox } from "../../components/zone-comment";
import { speechCursor } from "../../lib/palette";
import { useMobile } from "../../lib/use-mobile";
import { useArtifactActions } from "./artifact-actions";

type DocBlock = Block & { from: number; to: number; level: number };

// The paragraphs, headings, list items and code of the document, in order.
function docBlocks(editor: Editor): DocBlock[] {
  const out: DocBlock[] = [];
  editor.state.doc.descendants((node, pos) => {
    if (!node.isTextblock && !(node.isBlock && node.isLeaf)) return true;
    const el = editor.view.nodeDOM(pos);
    const at = out.length;
    if (el instanceof HTMLElement) {
      out.push({ el, start: at, end: at, from: pos, to: pos + node.nodeSize, level: node.type.name === "heading" ? node.attrs.level : 0 });
    }
    return false;
  });
  return out;
}

// The Markdown of some blocks, with the list or quote that holds them, so the
// agent finds the same text in the document.
function blocksMarkdown(editor: Editor, from: number, to: number): string {
  const start = editor.state.doc.resolve(from);
  let depth = start.sharedDepth(to);
  // A list item means nothing without its list.
  while (depth > 0 && !start.node(depth).type.isInGroup("block")) depth--;
  const offset = start.start(depth);
  const part = start.node(depth).cut(from - offset, to - offset).toJSON();
  return editor.markdown!.serialize(depth ? { type: "doc", content: [part] } : part).trim();
}

// ArtifactDocComments is the comment mode of a document. It picks whole blocks,
// as the plan does. It covers the text and not its scroller: the page still
// scrolls, and picking never moves the caret or edits the text.
export function ArtifactDocComments({ artifact, editor }: { artifact: Artifact; editor: Editor }) {
  const { setActive, quote } = useArtifactActions();
  const mobile = useMobile();
  const root = useRef<HTMLDivElement>(null);
  const [text, setText] = useState("");
  const [anchor, setAnchor] = useState<DOMRect | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const section = (block: Block): BlockRange => {
    const all = docBlocks(editor);
    const level = all[block.start]?.level;
    if (!level) return block;
    const next = all.findIndex((b, i) => i > block.start && b.level > 0 && b.level <= level);
    return { start: block.start, end: (next < 0 ? all.length : next) - 1 };
  };
  const { ranges, clear, getRect, handlers, overlay } = useBlockSelection({
    root, enabled: true, touchAdds: true, blocks: () => docBlocks(editor), section,
    onSelect: (next) => {
      const all = docBlocks(editor);
      setError(null);
      setText(next.map(({ start, end }) => blocksMarkdown(editor, all[start].from, all[end].to)).filter(Boolean).join("\n\n…\n\n"));
    },
  });
  const cancel = () => { clear(); setText(""); setError(null); };

  // The highlight is painted after the selection, and scrolls with the text.
  useEffect(() => {
    if (!ranges.length) return;
    const place = () => setAnchor(getRect());
    place();
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [ranges, getRect]);

  // If the agent edits the document meanwhile, the comment keeps the text that
  // was picked; its highlight could now fall on another block.
  useEffect(() => {
    editor.on("update", clear);
    return () => { editor.off("update", clear); };
  }, [editor, clear]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      // The comment box closes itself.
      if (e.key !== "Escape" || e.isComposing || e.defaultPrevented || text) return;
      e.preventDefault();
      e.stopPropagation();
      setActive(false);
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [text, setActive]);

  const submit = async (mode: "send" | "add", reply: string) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await quote(mode, artifact, text, reply);
      cancel();
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  return (
    // Keep the focus in the comment while picking more blocks.
    <div ref={root} data-no-swipe {...handlers} onMouseDown={(e) => e.preventDefault()} style={{ cursor: speechCursor() }}
      className="absolute inset-0 z-10 touch-pan-y select-none">
      {overlay}
      {!text && (
        <p className="pointer-events-none sticky top-3 z-20 mx-auto w-fit rounded-full bg-slate-900/90 px-3 py-1 text-xs text-white dark:bg-raised dark:text-text">
          {mobile ? "Pulsa los bloques que quieres comentar" : "Arrastra o pulsa sobre el texto que quieres comentar"}
        </p>
      )}
      {text && anchor && (
        <ZoneCommentBox anchor={anchor} busy={busy} error={error} contextLine={`${artifact.title} · ${text.replace(/\s+/g, " ")}`}
          onSend={(t) => void submit("send", t)} onAdd={(t) => void submit("add", t)} onCancel={cancel} />
      )}
    </div>
  );
}
