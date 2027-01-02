import type { Editor } from "@tiptap/react";
import { useEffect, useRef, useState } from "react";
import { rangeBox } from "../../components/block-selection";
import { findBlocks } from "../../lib/block-mark";
import { useMarkedComments } from "./artifact-actions";
import { docBlocks, docTexts } from "./doc-blocks";
import { QuoteMarks, type PlacedMark } from "./quote-marks";
import type { WhiteboardTools } from "./whiteboard-canvas";

// Where each kind of artifact draws the comments waiting in the message.

// usePlaced keeps the places, and renders only when one of them moves.
export function usePlaced() {
  const [marks, setMarks] = useState<PlacedMark[]>([]);
  const place = useRef((next: PlacedMark[]) => setMarks((now) => (JSON.stringify(now) === JSON.stringify(next) ? now : next))).current;
  return [marks, place] as const;
}

export function PageMarks({ artifact, page }: { artifact?: string; page: number }) {
  const comments = useMarkedComments(artifact, "page").filter((c) => c.mark.page === page);
  return <QuoteMarks unit="%" marks={comments.map((comment) => ({ comment, boxes: [comment.mark.rect] }))} />;
}

export function DocMarks({ artifact, editor }: { artifact: string; editor: Editor }) {
  const comments = useMarkedComments(artifact, "doc");
  const root = useRef<HTMLDivElement>(null);
  const [marks, setMarks] = usePlaced();
  useEffect(() => {
    const place = () => {
      const host = root.current;
      if (!host) return;
      const blocks = comments.length ? docBlocks(editor) : [];
      const texts = docTexts(blocks);
      setMarks(comments.map((comment) => ({ comment, boxes: comment.mark.blocks.flatMap((mark) => {
        const range = findBlocks(texts, mark);
        const box = range && rangeBox(host, blocks, range);
        return box ? [{ x: 4, y: box.top, w: host.clientWidth - 8, h: box.height }] : [];
      }) })));
    };
    place();
    if (!comments.length || !root.current) return;
    // Images and the width of the panel move the text.
    const observer = new ResizeObserver(place);
    observer.observe(root.current);
    const onChange = ({ transaction }: { transaction: { docChanged: boolean } }) => { if (transaction.docChanged) place(); };
    editor.on("transaction", onChange);
    return () => { observer.disconnect(); editor.off("transaction", onChange); };
  }, [comments, editor, setMarks]);
  return <div ref={root} className="pointer-events-none absolute inset-0"><QuoteMarks marks={marks} className="z-20" /></div>;
}

export function BoardMarks({ artifact, tools }: { artifact: string; tools: WhiteboardTools | null }) {
  const comments = useMarkedComments(artifact, "board");
  const [marks, setMarks] = usePlaced();
  useEffect(() => {
    const place = () => setMarks(tools ? comments.map((comment) => {
      const box = tools.place(comment.mark.ids);
      return { comment, boxes: box ? [box] : [] };
    }) : []);
    place();
    if (tools && comments.length) return tools.watch(place);
  }, [comments, tools, setMarks]);
  // Over the drawing and under the tools of Excalidraw.
  return <QuoteMarks marks={marks} className="z-[3] overflow-hidden" />;
}
