import { ChatText,CircleNotch } from "@phosphor-icons/react";
import { Icon,IconDot } from "../../components/icon";
import { useEffect,useLayoutEffect,useRef,useState,type ReactNode } from "react";
import type { Artifact } from "../../api/client";
import { useThreadLive } from "../../api/live";
import { useThreadView } from "../../api/queries/hooks";
import { Md } from "../../components/markdown";
import { ErrorText,uuid } from "../../components/ui";
import { addDraftQuote,removeDraftQuotes,useDraftQuotes } from "../../lib/draft-quotes";
import { QuoteSelection,type ArtifactQuoteRef,type CodeRef } from "../chat/quote-selection";
import { Composer } from "../composer/composer";
import { useThreadActivity } from "../../api/activity";
import { useAnchor } from "../../lib/anchor";
import { useMobile } from "../../lib/use-mobile";
import { useOutside } from "../composer/model-picker";
import { RefOpeners } from "../thread/ref-openers";
import { artifactControl } from "./artifact-composer";
import { ArtifactTarget,type TargetBox } from "./artifact-target";
import type { ActivePdfContext } from "./pdf-page-chip";

export function FloatingComposer({ threadId, artifact, pdf, target, onSent }: { threadId: string; artifact: Artifact; pdf: ActivePdfContext | null; target?: (box: TargetBox) => ReactNode; onSent?: () => void }) {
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
  const statusBox = useOutside(open, () => setOpen(false));
  const mobile = useMobile();
  const last = t && [...t.messages].reverse().find((m) => m.role === "assistant" && m.text.trim());
  // On phones the tab says what the agent is doing, so it shows only what that turn has written.
  const asked = t && [...t.messages].reverse().find((m) => m.role === "user");
  const pending = mobile && !!t?.running && !!last && !!asked && t.messages.indexOf(last) < t.messages.indexOf(asked);
  const answer = pending ? undefined : last?.text;
  const activity = useThreadActivity(threadId);
  const needsYou = t?.status === "waiting" || (t?.pending_questions ?? 0) > 0;
  const state = needsYou ? "Te necesita" : t?.running ? "Trabajando" : t?.status === "error" ? "Error" : "";
  // The dot marks an answer finished since the box opened and not looked at yet.
  const [seen, setSeen] = useState<string>();
  const loaded = !!t;
  useEffect(() => { if (loaded && (open || seen === undefined)) setSeen(last?.id ?? ""); }, [loaded, open, seen, last?.id]);
  const unread = !open && !t?.running && !!last && seen !== undefined && last.id !== seen;
  const dot = needsYou ? "warning" : t?.status === "error" ? "danger" : unread ? "info" : null;
  const scroll = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  useAnchor({ open: open && !mobile, trigger: statusBox, panel: scroll, at: "top", gap: 6, minWidth: 1 });
  // It follows what is being written; a finished answer on phones is read from the start.
  const fromStart = mobile && !t?.running;
  useLayoutEffect(() => { if (scroll.current && !fromStart) scroll.current.scrollTop = scroll.current.scrollHeight; }, [open, answer, fromStart]);
  useLayoutEffect(() => { if (open && fromStart && scroll.current) scroll.current.scrollTop = 0; }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  const news = needsYou ? "Te necesita" : t?.running ? activity ?? "Trabajando…" : t?.status === "error" ? "Error" : unread ? "Ha respondido" : "";
  const status = news ? { text: news, quiet: !!t?.running && !needsYou, open: () => setOpen(!open) } : undefined;
  const content = answer ? <Md>{answer}</Md> : <p className="text-slate-500 dark:text-muted">{pending ? "Todavía no ha escrito nada." : "Sin respuesta todavía."}</p>;
  const responseLabel = [open ? "Ocultar última respuesta" : "Ver última respuesta", state || (unread && "Nueva respuesta")].filter(Boolean).join(" · ");
  const response = (
    <button ref={trigger} type="button" onClick={() => setOpen(!open)} aria-expanded={open}
      title={responseLabel} aria-label={responseLabel} className={`${artifactControl} max-sm:!h-10 max-sm:!bg-transparent`}>
      <span className="relative">
        <Icon icon={ChatText} weight={open ? "fill" : "regular"} className="size-5" />
        {dot && <IconDot tone={dot} />}
        {t?.running && !needsYou && <Icon icon={CircleNotch} className="absolute -right-1 -top-1 size-3 animate-spin text-info" />}
      </span>
    </button>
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
            if (open && !mobile && !trigger.current?.contains(e.target as Node) && !scroll.current?.contains(e.target as Node)) setOpen(false);
          }}>
            {/* Outside the form so the answer can still be selected and quoted. */}
            {open && !mobile && (
              <div ref={scroll} role="region" aria-label="Última respuesta" tabIndex={0}
                className="popup fixed z-40 max-h-[35dvh] overflow-y-auto overscroll-contain px-4 py-3 text-sm text-slate-900 dark:text-text">
                {content}
              </div>
            )}
            <Composer t={t} artifact={{ ref: artifact, pdf, response,
              answer: mobile ? { open, content: (
                <div ref={scroll} role="region" aria-label="Última respuesta" tabIndex={0}
                  className="max-h-[min(18.75rem,40dvh)] min-h-0 overflow-y-auto overscroll-contain border-b border-slate-200 px-3.5 py-2.5 text-[0.8125rem] leading-5 text-slate-900 dark:border-border-strong dark:text-text [&>div]:space-y-2 [&>div>:first-child]:!mt-0 [&>div]:!text-[0.8125rem] [&>div]:!leading-5 [&_:is(h1,h2)]:!mt-3 [&_:is(h1,h2)]:!text-sm [&_:is(h3,h4)]:!mt-2 [&_:is(h3,h4)]:!text-[0.8125rem] [&_:not(pre)>code]:!bg-slate-200/70 dark:[&_:not(pre)>code]:!bg-hover">
                  {content}
                </div>
              ) } : undefined,
              target: (box) => <ArtifactTarget artifact={artifact} pdf={pdf} status={status}>{target?.(box)}</ArtifactTarget> }} onSent={() => { setOpen(false); onSent?.(); }} area={area}
              quotes={quotes} onRemoveQuotes={(ids) => removeDraftQuotes(threadId, ids)} />
          </div>
        </RefOpeners>
      ) : <p className="m-3 rounded-md bg-warning-subtle px-3 py-2 text-sm text-warning-text">Este hilo corre en otro nodo.</p>)}
    </>
  );
}

// FloatingBox centres the one-line box at the bottom, over the artifact. grow
// opens it out of the pill the artifact had there in the panel.
export function FloatingBox({ children, grow }: { children: ReactNode; grow?: boolean }) {
  return (
    <div data-keyboard="dock" className="pointer-events-none absolute inset-x-0 bottom-0 z-30 flex max-h-full flex-col items-center px-2 pb-2 sm:px-4 sm:pb-4">
      <div className={`${grow ? "box-grow" : ""} flex min-h-0 w-full max-w-[46rem] cursor-auto flex-col [&>*]:pointer-events-auto`}>{children}</div>
    </div>
  );
}
