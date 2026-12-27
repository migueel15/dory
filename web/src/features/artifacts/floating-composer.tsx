import { CaretDown,CaretRight,CircleNotch } from "@phosphor-icons/react";
import { Icon } from "../../components/icon";
import { useEffect,useLayoutEffect,useRef,useState,type ReactNode } from "react";
import { useThreadLive } from "../../api/live";
import { useThreadView } from "../../api/queries/hooks";
import { Md } from "../../components/markdown";
import { ErrorText,uuid } from "../../components/ui";
import { addDraftQuote,removeDraftQuotes,useDraftQuotes } from "../../lib/draft-quotes";
import { QuoteSelection,type ArtifactQuoteRef,type CodeRef } from "../chat/quote-selection";
import { Composer } from "../composer/composer";
import { RefOpeners } from "../thread/ref-openers";

// FloatingComposer is the box of a thread floating over a full screen
// artifact, with what the agent is doing and its last answer above it.
export function FloatingComposer({ threadId, onSent, above, disableQuoteSelection }: { threadId: string; onSent?: () => void; above?: ReactNode; disableQuoteSelection?: boolean }) {
  useThreadLive(threadId);
  const view = useThreadView(threadId, { staleTime: 5_000 });
  const t = view.data;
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
  const answer = [...(t?.messages ?? [])].reverse().find((m) => m.role === "assistant" && m.text.trim())?.text;
  const previewLine = answer?.split("\n")[0]?.replace(/[*_`#]+/g, "").trim();
  const scroll = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => { if (scroll.current) scroll.current.scrollTop = scroll.current.scrollHeight; }, [open, answer]);
  const statusHeader = t && (
    <div className="overflow-hidden rounded-t-3xl border-b border-slate-200/70 dark:border-border/70">
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="flex w-full items-center gap-2 px-4 py-2 text-left text-xs text-slate-500 hover:bg-slate-50/70 dark:text-muted dark:hover:bg-raised/40">
        {open ? <Icon icon={CaretDown} className="size-3 shrink-0" /> : <Icon icon={CaretRight} className="size-3 shrink-0" />}
        {t.running && <Icon icon={CircleNotch} className="size-3.5 shrink-0 animate-spin text-blue-500" />}
        <span className="shrink-0 font-medium text-slate-700 dark:text-text-secondary">{(t.status === "waiting" || (t.pending_questions ?? 0) > 0) ? "Te necesita" : t.running ? "Trabajando" : t.status === "error" ? "Error" : "Inactivo"}</span>
        {!open && previewLine && <span className="min-w-0 truncate">{previewLine}</span>}
      </button>
      {open && (
        <div
          ref={scroll}
          onClick={(e) => {
            if (window.getSelection()?.toString()) return;
            if ((e.target as HTMLElement).closest("a, button")) return;
            setOpen(false);
          }}
          className="max-h-[35dvh] cursor-pointer overflow-y-auto border-t border-slate-200/70 px-4 py-2.5 text-sm dark:border-border/70"
        >
          {answer ? <Md>{answer}</Md> : <p className="text-slate-500 dark:text-muted">Sin respuesta todavía.</p>}
        </div>
      )}
    </div>
  );
  return (
    <FloatingBox>
      {t?.local && !disableQuoteSelection && <QuoteSelection scope={threadId} onQuote={quote} />}
      {above}
      <ErrorText error={view.error} />
      {t && (t.local ? <RefOpeners thread={t} onOpen={onSent}><Composer key={t.id} t={t} header={statusHeader} onSent={onSent ?? (() => {})} area={area} quotes={quotes} onRemoveQuotes={(ids) => removeDraftQuotes(threadId, ids)} /></RefOpeners>
        : <p className="mx-3 my-3 rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-800 dark:bg-amber-950/40 dark:text-amber-300">Este hilo corre en otro nodo.</p>)}
    </FloatingBox>
  );
}

// FloatingBox centres its content at the bottom, over the artifact.
export function FloatingBox({ children }: { children: ReactNode }) {
  return (
    <div className="pointer-events-none absolute inset-x-0 bottom-0 z-30 flex flex-col items-center max-sm:px-2 max-sm:pb-2">
      <div className="pointer-events-auto cursor-auto w-full max-w-[55.2rem]">{children}</div>
    </div>
  );
}
