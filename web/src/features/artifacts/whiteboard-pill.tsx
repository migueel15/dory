import { ChatCircle,PencilSimple } from "@phosphor-icons/react";
import { Icon } from "../../components/icon";
import { useEffect,useState,type ReactNode } from "react";
import { api,type Artifact } from "../../api/client";
import { ZoneCommentBox } from "../../components/zone-comment";
import { ErrorText } from "../../components/ui";
import { events,openBoards,useEmitter } from "../../lib/store";
import { submitZoneComment } from "../chat/zone-comment-submit";
import { PdfQuickMessageBox } from "./artifact-pdf";
import type { WhiteboardTools } from "./whiteboard-canvas";

// boardRef is the line that tells the agent which board, and which elements,
// a message is about.
export const boardRef = (a: Artifact, ids: string[]) =>
  `Sobre el artefacto «${a.title}» (id: ${a.id}, whiteboard)${ids.length ? `: elementos ${ids.join(", ")}` : ""}`;

type BoardProps = { a: Artifact; threadId: string; tools: WhiteboardTools | null; selection: string[] };

const hintClass = "pointer-events-auto rounded-full bg-slate-900/90 px-3 py-1 text-xs text-white dark:bg-raised dark:text-text";

// useBoardComment is the comment mode of a board: once on, the next selection
// (a dragged box or clicked elements) opens the comment box next to it when the
// pointer lifts; clicking away closes the box and picking goes on. The comment
// goes to the thread as a zone (crop and context) with the elements' ids.
function useBoardComment({ a, threadId, tools, selection }: BoardProps) {
  const [picking, setPicking] = useState(false);
  const [anchor, setAnchor] = useState<DOMRect | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const hasSelection = selection.length > 0;
  useEffect(() => {
    if (!picking || !tools) return;
    return tools.pick(setAnchor);
  }, [picking, tools]);
  useEffect(() => { if (!hasSelection) setAnchor(null); }, [hasSelection]);
  const stop = () => { setPicking(false); setAnchor(null); setError(null); };
  const toggle = () => (picking ? stop() : setPicking(true));

  const comment = async (mode: "send" | "add", text: string) => {
    if (!tools) return;
    setBusy(true);
    setError(null);
    try {
      const zone = await tools.zone();
      if (!zone) throw new Error("Selecciona algún elemento de la pizarra");
      await submitZoneComment(threadId, {
        mode,
        comment: text,
        rect: zone.rect,
        capture: { crop: zone.crop, context: zone.context, meta: { source: "pizarra", label: a.title, detail: boardRef(a, zone.ids) } },
      });
      stop();
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  const ui: ReactNode = <>
    {picking && !anchor && <p className={hintClass}>Arrastra o pulsa sobre lo que quieres comentar</p>}
    {anchor && (
      <ZoneCommentBox anchor={anchor} busy={busy} error={error}
        contextLine={`${a.title} · ${selection.length === 1 ? "1 elemento" : `${selection.length} elementos`}`}
        onSend={(t) => void comment("send", t)} onAdd={(t) => void comment("add", t)} onCancel={() => setAnchor(null)} />
    )}
  </>;
  return { picking, toggle, stop, ui };
}

// WhiteboardPill floats at the bottom right of a board in the side panel: a
// quick message about the board (or its selection), with a PNG of it attached,
// and the comment mode.
export function WhiteboardPill(props: BoardProps) {
  const { a, threadId, tools, selection } = props;
  const [msgOpen, setMsgOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const comment = useBoardComment(props);
  const hasSelection = selection.length > 0;

  const sendMessage = async (text: string) => {
    const body = text.trim();
    if (!body || !tools) return;
    setBusy(true);
    setError(null);
    try {
      const shot = await tools.snapshot();
      const files = shot ? [(await api.upload(threadId, new File([shot.png], "pizarra.png", { type: "image/png" }))).id] : [];
      await api.send(threadId, `${boardRef(a, shot?.ids ?? [])}\n\n${body}`, files);
      setMsgOpen(false);
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  const button = "inline-flex h-7 items-center gap-1.5 rounded-full px-2.5 text-xs font-medium transition disabled:opacity-40";
  const idle = "text-slate-600 hover:bg-slate-100 dark:text-text-secondary dark:hover:bg-raised dark:hover:text-text";
  const on = "bg-slate-200/90 text-slate-900 dark:bg-raised dark:text-text";
  return (
    // Bottom right, level with Excalidraw's bottom buttons (packed to the left).
    <div className="pointer-events-none absolute bottom-2.5 right-3 z-30 flex flex-col items-end gap-2 pl-3">
      {msgOpen && (
        <PdfQuickMessageBox busy={busy} onSend={sendMessage} onClose={() => setMsgOpen(false)}
          placeholder={hasSelection ? `Mensaje sobre ${selection.length === 1 ? "el elemento" : `${selection.length} elementos`}…` : "Mensaje sobre la pizarra…"} />
      )}
      {comment.ui}
      {error ? <div className="pointer-events-auto rounded-md bg-white/95 px-2 dark:bg-surface/95"><ErrorText error={error} /></div> : null}
      <div className="pointer-events-auto flex items-center gap-1 rounded-full border border-slate-200/90 bg-white/95 px-1.5 py-1 shadow-lg shadow-slate-900/10 backdrop-blur-sm dark:border-border-strong dark:bg-surface/95 dark:shadow-black/50">
        <button type="button" aria-pressed={msgOpen} onClick={() => { setMsgOpen((v) => !v); comment.stop(); }}
          title={hasSelection ? "Escribir un mensaje sobre la selección" : "Escribir un mensaje sobre la pizarra"}
          className={`${button} ${msgOpen ? on : idle}`}>
          <Icon icon={PencilSimple} className="size-3.5" /><span>Mensaje</span>
        </button>
        <div className="h-4 w-px bg-slate-200 dark:bg-border-strong" />
        <button type="button" aria-pressed={comment.picking}
          onClick={() => { setMsgOpen(false); comment.toggle(); }}
          title={comment.picking ? "Dejar de comentar" : "Comentar: después arrastra o pulsa sobre lo que quieres comentar"}
          className={`${button} ${comment.picking ? "bg-blue-100 text-blue-700 dark:bg-blue-500/20 dark:text-blue-300" : idle}`}>
          <Icon icon={ChatCircle} weight={comment.picking ? "fill" : "regular"} className="size-4" /><span>Comentar</span>
        </button>
      </div>
    </div>
  );
}

// WhiteboardFullComment is the comment mode of a full screen board, driven by
// the button of the thread's floating box: the board tells which one is open
// (openBoards, whiteboardState) and the button asks it to toggle.
export function WhiteboardFullComment(props: BoardProps) {
  const { a, threadId } = props;
  const comment = useBoardComment(props);
  useEffect(() => {
    openBoards.set(threadId, { artifact: a.id, picking: comment.picking });
    events.whiteboardState.emit({ thread: threadId, artifact: a.id, picking: comment.picking, open: true });
  }, [threadId, a.id, comment.picking]);
  useEffect(() => () => {
    openBoards.delete(threadId);
    events.whiteboardState.emit({ thread: threadId, artifact: a.id, picking: false, open: false });
  }, [threadId, a.id]);
  useEmitter(events.whiteboardAction, (ev) => { if (ev.artifact === a.id) comment.toggle(); });
  // The hint sits over the board, clear of the floating box.
  return <div className="pointer-events-none absolute inset-x-0 top-3 z-30 flex flex-col items-center">{comment.ui}</div>;
}
