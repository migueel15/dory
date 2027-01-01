import { CaretDown,CaretUp,CircleNotch } from "@phosphor-icons/react";
import { Icon } from "../../components/icon";
import { useEffect,useLayoutEffect,useRef,useState,type ReactNode } from "react";
import type { Artifact } from "../../api/client";
import { useThreadLive } from "../../api/live";
import { useThreadView } from "../../api/queries/hooks";
import { Md } from "../../components/markdown";
import { ErrorText,uuid } from "../../components/ui";
import { addDraftQuote,removeDraftQuotes,useDraftQuotes } from "../../lib/draft-quotes";
import { QuoteSelection,type ArtifactQuoteRef,type CodeRef } from "../chat/quote-selection";
import { Composer } from "../composer/composer";
import { useAnchor } from "../../lib/anchor";
import { events } from "../../lib/store";
import { useOutside } from "../composer/model-picker";
import { RefOpeners } from "../thread/ref-openers";
import { useActiveBoard, useActivePdfContext } from "./pdf-page-chip";

const tab = "inline-flex h-11 min-w-0 items-center justify-center gap-1 rounded-full px-2 text-xs font-medium text-slate-600 @max-[24rem]:gap-0.5 @max-[24rem]:px-1 hover:bg-slate-100 sm:h-9 dark:text-text-secondary dark:hover:bg-raised";

export function FloatingComposer({ threadId, artifact, onSent }: { threadId: string; artifact: Artifact; onSent?: () => void }) {
  useThreadLive(threadId);
  const view = useThreadView(threadId, { staleTime: 5_000 });
  const t = view.data;
  const pdf = useActivePdfContext(artifact);
  const board = useActiveBoard(threadId);
  const area = useRef<HTMLTextAreaElement>(null);
  const quotes = useDraftQuotes(threadId);
  const quoteCount = useRef(quotes.length);
  useEffect(() => {
    if (quotes.length > quoteCount.current && !document.activeElement?.closest("[data-file-path]")) {
      area.current?.focus({ preventScroll: true });
    }
    quoteCount.current = quotes.length;
  }, [quotes.length]);
  const quote = (text: string, reply: string, code?: CodeRef, artifact?: ArtifactQuoteRef) => addDraftQuote(threadId, { id: uuid(), text, reply, code, artifact });
  const [open, setOpen] = useState(false);
  const statusBox = useOutside(open, () => setOpen(false));
  const last = t && [...t.messages].reverse().find((m) => m.role === "assistant" && m.text.trim());
  const answer = last?.text;
  const needsYou = t?.status === "waiting" || (t?.pending_questions ?? 0) > 0;
  const state = needsYou ? "Te necesita" : t?.running ? "Trabajando" : t?.status === "error" ? "Error" : "Inactivo";
  // The dot marks an answer finished since the box opened and not looked at yet.
  const [seen, setSeen] = useState<string>();
  const loaded = !!t;
  useEffect(() => { if (loaded && (open || seen === undefined)) setSeen(last?.id ?? ""); }, [loaded, open, seen, last?.id]);
  const unread = !open && !t?.running && !!last && seen !== undefined && last.id !== seen;
  const dot = needsYou ? "bg-warning" : t?.status === "error" ? "bg-danger" : unread ? "bg-accent-mark" : "";
  const scroll = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  useAnchor({ open, trigger: statusBox, panel: scroll, at: "top", gap: 6, minWidth: 1 });
  useLayoutEffect(() => { if (scroll.current) scroll.current.scrollTop = scroll.current.scrollHeight; }, [open, answer]);
  const label = needsYou || t?.running || t?.status === "error" ? state : "Respuesta";
  const comment = pdf ? {
    active: pdf.zoneMode,
    toggle: () => events.pdfAction.emit({ artifact: pdf.id, action: "zone" }),
  } : board?.artifact === artifact.id ? {
    active: board.picking,
    toggle: () => events.whiteboardAction.emit({ artifact: board.artifact, action: "comment" }),
  } : null;
  const controls = (
    <>
      <button ref={trigger} type="button" onClick={() => setOpen(!open)} aria-expanded={open}
        title={open ? "Ocultar última respuesta" : "Ver última respuesta"} aria-label={`${unread ? "Nueva respuesta" : state}. ${open ? "Ocultar" : "Ver"} última respuesta`}
        className={`${tab} max-w-full ${open ? "bg-slate-100 dark:bg-raised" : ""}`}>
        {t?.running && !needsYou && <Icon icon={CircleNotch} className="size-4 shrink-0 animate-spin text-info" />}
        {dot && <span aria-hidden="true" className={`size-2 shrink-0 rounded-full ${dot}`} />}
        <span className="truncate">{label}</span>
        <Icon icon={open ? CaretDown : CaretUp} className="size-3.5 shrink-0" />
      </button>
      {comment && <>
        <span aria-hidden="true" className="h-4 w-px shrink-0 bg-slate-200 dark:bg-border-strong" />
        <button type="button" onClick={comment.toggle} aria-pressed={!!comment.active} title={comment.active ? "Dejar de comentar" : "Comentar una zona"}
          className={`${tab} shrink-0 aria-pressed:bg-accent-subtle aria-pressed:text-accent-text`}>
          {comment.active ? "Cancelar" : "Comentar"}
        </button>
      </>}
    </>
  );
  return (
    <>
      {t?.local && <QuoteSelection scope={threadId} onQuote={quote} />}
      <ErrorText error={view.error} />
      {t && (t.local ? (
        <RefOpeners thread={t} onOpen={onSent}>
          <div ref={statusBox} className="relative flex min-h-0 flex-col" onKeyDown={(e) => {
            if (open && e.key === "Escape") { e.stopPropagation(); setOpen(false); trigger.current?.focus(); }
          }} onPointerDownCapture={(e) => {
            if (open && !trigger.current?.contains(e.target as Node) && !scroll.current?.contains(e.target as Node)) setOpen(false);
          }}>
            {/* Outside the form so the answer can still be selected and quoted. */}
            {open && (
              <div ref={scroll} role="region" aria-label="Última respuesta" tabIndex={0}
                className="popup fixed z-40 max-h-[35dvh] overflow-y-auto overscroll-contain px-4 py-3 text-sm text-slate-900 dark:text-text">
                {answer ? <Md>{answer}</Md> : <p className="text-slate-500 dark:text-muted">Sin respuesta todavía.</p>}
              </div>
            )}
            <Composer t={t} artifact={{ pdf, controls }} onSent={onSent ?? (() => {})} area={area}
              quotes={quotes} onRemoveQuotes={(ids) => removeDraftQuotes(threadId, ids)} />
          </div>
        </RefOpeners>
      ) : <p className="m-3 rounded-md bg-warning-subtle px-3 py-2 text-sm text-warning-text">Este hilo corre en otro nodo.</p>)}
    </>
  );
}

// FloatingBox centres the one-line box at the bottom, over the artifact.
export function FloatingBox({ children }: { children: ReactNode }) {
  return (
    <div data-keyboard="dock" className="pointer-events-none absolute inset-x-0 bottom-0 z-30 flex max-h-full flex-col items-center px-2 pb-2 sm:px-4 sm:pb-4">
      <div className="flex min-h-0 w-full max-w-[46rem] cursor-auto flex-col [&>*]:pointer-events-auto">{children}</div>
    </div>
  );
}
