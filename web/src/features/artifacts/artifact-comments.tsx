import type { RefObject, WheelEvent } from "react";
import type { Artifact } from "../../api/client";
import { ZoneCommentLayer } from "../../components/zone-comment";
import { captureImageZone, type NormalizedRect } from "../../lib/zone-capture";
import type { QuoteMark } from "../chat/quote-selection";
import { useArtifactActions } from "./artifact-actions";
import { markCode } from "./artifact-app-marks";

// A zone tied to an element of the app, by its way down from the body.
export type AppPlace = { path: number[]; rect: NormalizedRect };

// The words of the code under a dragged zone, including wrapped lines.
function textInBox(root: Element, box: DOMRect) {
  const hits = (r: DOMRect) => r.right > box.left && r.left < box.right && r.bottom > box.top && r.top < box.bottom;
  const range = document.createRange();
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const words: string[] = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    range.selectNodeContents(node);
    if (!hits(range.getBoundingClientRect())) continue;
    for (const match of (node.textContent ?? "").matchAll(/\S+/g)) {
      range.setStart(node, match.index);
      range.setEnd(node, match.index + match[0].length);
      if (Array.from(range.getClientRects()).some(hits)) words.push(match[0]);
    }
  }
  return words.join(" ");
}

// ArtifactAppComments comments a zone of an app: a capture with the texts in it
// on the preview, or the words under it on the code.
export function ArtifactAppComments({ artifact, stage, preview, onScroll }: {
  artifact: Artifact;
  stage: RefObject<HTMLDivElement | null>;
  preview?: { inspect: (rect: NormalizedRect) => Promise<string>; capture: () => Promise<Blob | null>; mark: (rect: NormalizedRect) => Promise<AppPlace | null> };
  // The wheel over the layer, for the page under it.
  onScroll: (e: WheelEvent) => void;
}) {
  const { active, setActive, quote, zone } = useArtifactActions();
  if (!active || artifact.archived_at) return null;
  const describe = async (rect: NormalizedRect, bounds: DOMRect) => {
    const root = stage.current?.querySelector(".cm-content");
    const text = preview ? await preview.inspect(rect) : root ? textInBox(root, bounds) : "";
    if (text.trim()) return text.trim();
    const pct = (n: number) => Math.round(n * 100);
    return `Zona seleccionada (x ${pct(rect.x)}–${pct(rect.x + rect.w)} %, y ${pct(rect.y)}–${pct(rect.y + rect.h)} %)`;
  };
  const place = async (rect: NormalizedRect): Promise<QuoteMark | undefined> => {
    if (preview) {
      const at = await preview.mark(rect);
      return at ? { kind: "app", artifact: artifact.id, ...at } : undefined;
    }
    const host = stage.current?.getBoundingClientRect();
    const lines = host && markCode(stage.current, new DOMRect(host.left + rect.x * host.width, host.top + rect.y * host.height, rect.w * host.width, rect.h * host.height));
    return lines ? { kind: "code", artifact: artifact.id, blocks: [lines] } : undefined;
  };
  const submit = async (mode: "send" | "add", text: string, comment: string, rect: NormalizedRect) => {
    const mark = mode === "add" ? await place(rect) : undefined;
    const image = await preview?.capture();
    // Some pages cannot be captured: the description still says what it is about.
    if (!image) return quote(mode, artifact, text, comment, mark);
    const url = URL.createObjectURL(image);
    try {
      const { crop, context } = await captureImageZone(url, rect);
      const { id, title } = artifact;
      await zone({ mode, comment, rect, capture: { crop, context,
        meta: { source: "app", label: title, detail: `Sobre el artefacto «${title}» (id: ${id}, app): ${text}` } } }, mark);
    } finally {
      URL.revokeObjectURL(url);
    }
  };
  return <ZoneCommentLayer active sourceLabel={artifact.title} describe={describe} onCancel={() => setActive(false)} onQuote={submit} onWheel={onScroll} />;
}
