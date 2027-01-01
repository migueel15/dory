import { ChatCircle } from "@phosphor-icons/react";
import type { RefObject } from "react";
import type { Artifact } from "../../api/client";
import { Icon } from "../../components/icon";
import { ZoneCommentLayer } from "../../components/zone-comment";
import { captureImageZone, type NormalizedRect } from "../../lib/zone-capture";
import { useArtifactActions } from "./artifact-actions";
import { ArtifactSidePill, artifactSidePillButton, artifactSidePillIdle } from "./artifact-side-pill";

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
export function ArtifactAppComments({ artifact, stage, preview }: {
  artifact: Artifact;
  stage: RefObject<HTMLDivElement | null>;
  preview?: { inspect: (rect: NormalizedRect) => Promise<string>; capture: () => Promise<Blob | null> };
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
  const submit = async (mode: "send" | "add", text: string, comment: string, rect: NormalizedRect) => {
    const image = await preview?.capture();
    // Some pages cannot be captured: the description still says what it is about.
    if (!image) return quote(mode, artifact, text, comment);
    const url = URL.createObjectURL(image);
    try {
      const { crop, context } = await captureImageZone(url, rect);
      const { id, title } = artifact;
      await zone({ mode, comment, rect, capture: { crop, context,
        meta: { source: "app", label: title, detail: `Sobre el artefacto «${title}» (id: ${id}, app): ${text}` } } });
    } finally {
      URL.revokeObjectURL(url);
    }
  };
  return <ZoneCommentLayer active sourceLabel={artifact.title} describe={describe} onCancel={() => setActive(false)} onQuote={submit} />;
}

// ArtifactCommentPill is the quick message and the comment button of the side panel.
export function ArtifactCommentPill({ artifact, threadId }: { artifact: Artifact; threadId: string }) {
  const { active, setActive } = useArtifactActions();
  if (artifact.archived_at) return null;
  return (
    <ArtifactSidePill threadId={threadId} artifact={artifact} onOpenMessage={() => setActive(false)}
      actions={
        <button type="button" aria-pressed={active} onClick={() => setActive(!active)}
          title={active ? "Dejar de comentar" : "Comentar una zona"}
          className={`${artifactSidePillButton} ${active ? "bg-accent-subtle text-accent-text" : artifactSidePillIdle}`}>
          <Icon icon={ChatCircle} weight={active ? "fill" : "regular"} className="size-4" />
          <span>Comentar</span>
        </button>
      }
    />
  );
}
