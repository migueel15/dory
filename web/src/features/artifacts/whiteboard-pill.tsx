import { useEffect,useState,type ReactNode } from "react";
import type { Artifact } from "../../api/client";
import { ZoneCommentBox } from "../../components/zone-comment";
import { useArtifactActions } from "./artifact-actions";
import { ArtifactSidePill } from "./artifact-side-pill";
import type { WhiteboardTools } from "./whiteboard-canvas";

// boardRef is the line that tells the agent which board, and which elements,
// a message is about.
export const boardRef = (a: Artifact, ids: string[]) =>
  `Sobre el artefacto «${a.title}» (id: ${a.id}, whiteboard)${ids.length ? `: elementos ${ids.join(", ")}` : ""}`;

type BoardProps = { a: Artifact; tools: WhiteboardTools | null; selection: string[] };

const hintClass = "pointer-events-auto rounded-full bg-slate-900/90 px-3 py-1 text-xs text-white dark:bg-raised dark:text-text";

// useBoardComment is the comment mode of a board: once on, the next selection
// (a dragged box or clicked elements) opens the comment box next to it when the
// pointer lifts; clicking away closes the box and picking goes on. The comment
// goes to the thread as a zone (crop and context) with the elements' ids.
function useBoardComment({ a, tools, selection }: BoardProps): ReactNode {
  const { active: picking, zone: submit } = useArtifactActions();
  const [anchor, setAnchor] = useState<DOMRect | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  // Each comment added starts a new pick, with nothing selected.
  const [round, setRound] = useState(0);
  const hasSelection = selection.length > 0;
  useEffect(() => {
    if (!picking || !tools) return;
    return tools.pick(setAnchor);
  }, [picking, tools, round]);
  useEffect(() => { if (!hasSelection || !picking) setAnchor(null); }, [hasSelection, picking]);

  const comment = async (mode: "send" | "add", text: string) => {
    if (!tools) return;
    setBusy(true);
    setError(null);
    try {
      const zone = await tools.zone();
      if (!zone) throw new Error("Selecciona algún elemento de la pizarra");
      await submit({
        mode,
        comment: text,
        rect: zone.rect,
        capture: { crop: zone.crop, context: zone.context, meta: { source: "pizarra", label: a.title, detail: boardRef(a, zone.ids) } },
      }, { kind: "board", artifact: a.id, ids: zone.ids });
      setAnchor(null);
      setRound((n) => n + 1);
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  return <>
    {picking && !anchor && <p className={hintClass}>Arrastra o pulsa sobre lo que quieres comentar</p>}
    {anchor && (
      <ZoneCommentBox anchor={anchor} busy={busy} error={error}
        contextLine={`${a.title} · ${selection.length === 1 ? "1 elemento" : `${selection.length} elementos`}`}
        onSend={(t) => void comment("send", t)} onAdd={(t) => void comment("add", t)} onCancel={() => setAnchor(null)} />
    )}
  </>;
}

// WhiteboardPill is the comment mode of a board beside its chat, level with
// Excalidraw's bottom buttons (packed to the left).
export function WhiteboardPill(props: BoardProps) {
  return <ArtifactSidePill align="right" above={useBoardComment(props)} />;
}

export function WhiteboardFullComment(props: BoardProps) {
  const comment = useBoardComment(props);
  // The hint sits over the board, clear of the floating box.
  return <div className="pointer-events-none absolute inset-x-0 top-3 z-30 flex flex-col items-center">{comment}</div>;
}
