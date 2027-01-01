import { ChatCircle } from "@phosphor-icons/react";
import type { RefObject } from "react";
import type { Artifact } from "../../api/client";
import { Icon } from "../../components/icon";
import { ZoneCommentLayer } from "../../components/zone-comment";
import type { NormalizedRect } from "../../lib/zone-capture";
import { useArtifactActions } from "./artifact-actions";
import { ArtifactSidePill, artifactSidePillButton, artifactSidePillIdle } from "./artifact-side-pill";

// Read the rendered words, including wrapped lines and inline formatting.
// A selection must not move the editor caret or change the document.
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
  for (const [i, image] of Array.from(root.querySelectorAll("img")).entries()) {
    if (hits(image.getBoundingClientRect())) words.push(`[Imagen ${i + 1}: ${image.alt || "sin descripción"}]`);
  }
  return words.join(" ");
}

export function ArtifactTextComments({ artifact, threadId, top, stage, inspect }: {
  artifact: Artifact;
  threadId?: string;
  top?: boolean;
  stage: RefObject<HTMLDivElement | null>;
  inspect?: (rect: NormalizedRect) => Promise<string>;
}) {
  const { active, setActive, quote } = useArtifactActions();
  if (artifact.archived_at) return null;
  const describe = async (rect: NormalizedRect, bounds: DOMRect) => {
    const root = stage.current?.querySelector("[data-doc-editor], .cm-content");
    const text = inspect ? await inspect(rect) : root ? textInBox(root, bounds) : "";
    if (text.trim()) return text.trim();
    const pct = (n: number) => Math.round(n * 100);
    return `Zona seleccionada (x ${pct(rect.x)}–${pct(rect.x + rect.w)} %, y ${pct(rect.y)}–${pct(rect.y + rect.h)} %)`;
  };
  return <>
    {active && <ZoneCommentLayer active sourceLabel={artifact.title} describe={describe}
      onCancel={() => setActive(false)} onQuote={(mode, text, reply) => quote(mode, artifact, text, reply)} />}
    {!top && threadId && (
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
    )}
  </>;
}
