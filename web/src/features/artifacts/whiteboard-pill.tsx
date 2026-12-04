import { ChatCircle,PencilSimple } from "@phosphor-icons/react";
import { useRef,useState } from "react";
import { api,type Artifact } from "../../api/client";
import { ZoneCommentBox } from "../../components/zone-comment";
import { ErrorText } from "../../components/ui";
import { submitZoneComment } from "../chat/zone-comment-submit";
import { PdfQuickMessageBox } from "./artifact-pdf";
import type { WhiteboardTools } from "./whiteboard-canvas";

// boardRef is the line that tells the agent which board, and which elements,
// a message is about.
export const boardRef = (a: Artifact, ids: string[]) =>
  `Sobre el artefacto «${a.title}» (id: ${a.id}, whiteboard)${ids.length ? `: elementos ${ids.join(", ")}` : ""}`;

// WhiteboardPill floats at the bottom of a board in the side panel: a quick
// message about the board (or its selection), with a PNG of it attached, and a
// comment on the selected elements, sent as a zone (crop and context).
export function WhiteboardPill({ a, threadId, tools, selection }: { a: Artifact; threadId: string; tools: WhiteboardTools | null; selection: string[] }) {
  const [msgOpen, setMsgOpen] = useState(false);
  const [commenting, setCommenting] = useState<DOMRect | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [hint, setHint] = useState(false);
  const pill = useRef<HTMLDivElement>(null);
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
      setCommenting(null);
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
    // It sits above Excalidraw's own bottom bar, which stays at the bottom.
    <div className="pointer-events-none absolute inset-x-0 bottom-[4.25rem] z-30 flex flex-col items-center gap-2 px-3">
      {msgOpen && (
        <PdfQuickMessageBox busy={busy} onSend={sendMessage} onClose={() => setMsgOpen(false)}
          placeholder={hasSelection ? `Mensaje sobre ${selection.length === 1 ? "el elemento" : `${selection.length} elementos`}…` : "Mensaje sobre la pizarra…"} />
      )}
      {hint && !hasSelection && (
        <p className="pointer-events-auto rounded-full bg-slate-900/90 px-3 py-1 text-xs text-white dark:bg-raised dark:text-text">Selecciona en la pizarra lo que quieres comentar</p>
      )}
      {error ? <div className="pointer-events-auto rounded-md bg-white/95 px-2 dark:bg-surface/95"><ErrorText error={error} /></div> : null}
      <div ref={pill} className="pointer-events-auto flex items-center gap-1 rounded-full border border-slate-200/90 bg-white/95 px-1.5 py-1 shadow-lg shadow-slate-900/10 backdrop-blur-sm dark:border-border-strong dark:bg-surface/95 dark:shadow-black/50">
        <button type="button" aria-pressed={msgOpen} onClick={() => { setMsgOpen((v) => !v); setCommenting(null); }}
          title={hasSelection ? "Escribir un mensaje sobre la selección" : "Escribir un mensaje sobre la pizarra"}
          className={`${button} ${msgOpen ? on : idle}`}>
          <PencilSimple className="size-3.5" /><span>Mensaje</span>
        </button>
        <div className="h-4 w-px bg-slate-200 dark:bg-border-strong" />
        <button type="button" aria-pressed={!!commenting}
          onClick={() => {
            setMsgOpen(false);
            // Without a selection it says what to do instead of doing nothing.
            if (!hasSelection && !commenting) { setHint(true); window.setTimeout(() => setHint(false), 3000); return; }
            setCommenting(commenting ? null : pill.current?.getBoundingClientRect() ?? null);
          }}
          title={hasSelection ? "Comentar los elementos seleccionados" : "Selecciona elementos para comentarlos"}
          className={`${button} ${commenting ? "bg-blue-100 text-blue-700 dark:bg-blue-500/20 dark:text-blue-300" : idle}`}>
          <ChatCircle weight={commenting ? "fill" : "regular"} className="size-4" /><span>Comentar</span>
        </button>
      </div>
      {commenting && (
        <ZoneCommentBox anchor={commenting} busy={busy} error={error}
          contextLine={`${a.title} · ${selection.length === 1 ? "1 elemento" : `${selection.length} elementos`}`}
          onSend={(t) => void comment("send", t)} onAdd={(t) => void comment("add", t)} onCancel={() => setCommenting(null)} />
      )}
    </div>
  );
}
