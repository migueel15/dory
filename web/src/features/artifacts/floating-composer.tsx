import { ChatCircleText,CircleNotch } from "@phosphor-icons/react";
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
import { lineButton } from "../composer/composer-styles";
import { useOutside } from "../composer/model-picker";
import { RefOpeners } from "../thread/ref-openers";
import { PdfComposerActions, WhiteboardComposerActions, useActiveBoard, useActivePdfContext } from "./pdf-page-chip";

// FloatingComposer is the box of a thread floating over a full screen
// artifact. The button beside its + says what the agent is doing and opens its
// last answer above the box.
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
  useLayoutEffect(() => { if (scroll.current) scroll.current.scrollTop = scroll.current.scrollHeight; }, [open, answer]);
  const status = t && (
    <div ref={statusBox} onKeyDown={(e) => { if (open && e.key === "Escape") { e.stopPropagation(); setOpen(false); } }}>
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} title={`${state} · ${open ? "Ocultar" : "Ver"} la última respuesta`} aria-label={`${state}. Última respuesta`}
        className={`relative ${lineButton} ${open ? "bg-slate-100 dark:bg-raised" : ""}`}>
        {t.running && !needsYou ? <Icon icon={CircleNotch} className="size-5 animate-spin text-info" /> : <Icon icon={ChatCircleText} className="size-5" />}
        {dot && <span aria-hidden="true" className={`absolute right-1.5 top-1.5 size-2 rounded-full ${dot}`} />}
      </button>
      {open && (
        <div ref={scroll} role="region" aria-label="Última respuesta" className="popup absolute inset-x-0 bottom-full z-20 mb-2 max-h-[35dvh] overflow-y-auto overscroll-contain px-4 py-3 text-sm">
          {answer ? <Md>{answer}</Md> : <p className="text-slate-500 dark:text-muted">Sin respuesta todavía.</p>}
        </div>
      )}
    </div>
  );
  const actions = pdf ? <PdfComposerActions activePdf={pdf} />
    : board?.artifact === artifact.id ? <WhiteboardComposerActions board={board} /> : null;
  return (
    <>
      {t?.local && <QuoteSelection scope={threadId} onQuote={quote} />}
      <ErrorText error={view.error} />
      {t && (t.local ? (
        <RefOpeners thread={t} onOpen={onSent}>
          <Composer t={t} artifact={{ status, actions, pdf }} onSent={onSent ?? (() => {})} area={area}
            quotes={quotes} onRemoveQuotes={(ids) => removeDraftQuotes(threadId, ids)} />
        </RefOpeners>
      ) : <p className="m-3 rounded-md bg-warning-subtle px-3 py-2 text-sm text-warning-text">Este hilo corre en otro nodo.</p>)}
    </>
  );
}

// FloatingBox centres the one-line box at the bottom, over the artifact.
export function FloatingBox({ children }: { children: ReactNode }) {
  return (
    <div className="pointer-events-none absolute inset-x-0 bottom-0 z-30 flex max-h-full flex-col items-center px-2 pb-2 sm:px-4 sm:pb-4">
      <div className="pointer-events-auto flex min-h-0 w-full max-w-[44rem] cursor-auto flex-col">{children}</div>
    </div>
  );
}
