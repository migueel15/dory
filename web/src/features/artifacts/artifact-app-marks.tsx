import { EditorView } from "@codemirror/view";
import { useEffect, useState, type RefObject } from "react";
import { findBlocks, markBlocks } from "../../lib/block-mark";
import type { PixelRect } from "../../lib/zone-capture";
import { useMarkedComments } from "./artifact-actions";
import { usePlaced } from "./artifact-marks";
import { QuoteMarks } from "./quote-marks";

// The comments waiting in the message over an app: its preview, which scrolls
// inside its frame and tells where they are (app-marks.js), and its code.

export function AppMarks({ artifact, frame }: { artifact: string; frame: RefObject<HTMLIFrameElement | null> }) {
  const comments = useMarkedComments(artifact, "app");
  const [rects, setRects] = useState<Record<string, PixelRect>>({});
  useEffect(() => {
    const send = () => frame.current?.contentWindow?.postMessage({ doryMarks: comments.map(({ id, mark }) => ({ id, path: mark.path, rect: mark.rect })) }, "*");
    const onMessage = ({ source, data }: MessageEvent) => {
      if (!frame.current || source !== frame.current.contentWindow) return;
      if (data?.doryMarksReady) send();
      else if (data?.doryMarkRects) setRects(data.doryMarkRects);
    };
    window.addEventListener("message", onMessage);
    send();
    return () => window.removeEventListener("message", onMessage);
  }, [comments, frame]);
  return <QuoteMarks className="z-30 overflow-hidden" marks={comments.map((comment) => ({ comment, boxes: rects[comment.id] ? [rects[comment.id]] : [] }))} />;
}

const codeView = (stage: HTMLElement | null) => {
  const el = stage?.querySelector<HTMLElement>(".cm-editor");
  return el ? EditorView.findFromDOM(el) : null;
};
const codeLines = (view: EditorView) => view.state.doc.toString().split("\n");

// The lines of the code under a zone on screen.
export function markCode(stage: HTMLElement | null, box: DOMRect) {
  const view = codeView(stage);
  if (!view) return null;
  const line = (x: number, y: number) => view.state.doc.lineAt(view.posAtCoords({ x, y }, false)).number - 1;
  return markBlocks(codeLines(view), { start: line(box.left, box.top), end: line(box.right, box.bottom) });
}

export function CodeMarks({ artifact, code, stage }: { artifact: string; code: string; stage: RefObject<HTMLDivElement | null> }) {
  const comments = useMarkedComments(artifact, "code");
  const [marks, setMarks] = usePlaced();
  useEffect(() => {
    const host = stage.current;
    const view = codeView(host);
    if (!host || !view || !comments.length) { setMarks([]); return; }
    const lines = codeLines(view);
    const found = comments.map((comment) => ({ comment, ranges: comment.mark.blocks.flatMap((mark) => findBlocks(lines, mark) ?? []) }));
    let frame = 0;
    const place = () => {
      const from = host.getBoundingClientRect();
      const text = view.contentDOM.getBoundingClientRect();
      setMarks(found.map(({ comment, ranges }) => ({ comment, boxes: ranges.map(({ start, end }) => {
        const top = view.lineBlockAt(view.state.doc.line(start + 1).from).top;
        const bottom = view.lineBlockAt(view.state.doc.line(end + 1).from).bottom;
        return { x: text.left - from.left, y: view.documentTop - from.top + top, w: text.width - 4, h: bottom - top };
      }) })));
    };
    // The editor measures the lines that come into view after the scroll.
    const soon = () => { place(); cancelAnimationFrame(frame); frame = requestAnimationFrame(place); };
    soon();
    host.addEventListener("scroll", soon, true);
    const observer = new ResizeObserver(soon);
    observer.observe(view.contentDOM);
    return () => { cancelAnimationFrame(frame); host.removeEventListener("scroll", soon, true); observer.disconnect(); };
  }, [comments, code, stage, setMarks]);
  return <QuoteMarks marks={marks} className="z-30 overflow-hidden" />;
}
