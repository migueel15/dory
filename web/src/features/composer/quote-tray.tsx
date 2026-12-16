import { Code,FileText,Quotes,X } from "@phosphor-icons/react";
import { memo,useLayoutEffect,useRef } from "react";
import { api } from "../../api/client";
import type { DraftQuote } from "../chat/quote-selection";
import { quoteLabel } from "./composer-tokens";
import { useCodeTip } from "./queue";

// The quotes and code references of a draft, with their hover card. Memoized so
// typing in the box does not render them again.
export const QuoteTray = memo(function QuoteTray({ threadId, quotes, onRemoveQuotes }: {
  threadId: string;
  quotes: DraftQuote[];
  onRemoveQuotes: (ids: string[]) => void;
}) {
  const quoteList = useRef<HTMLUListElement>(null);
  const codeTip = useCodeTip();
  const latestQuote = quotes.at(-1)?.id;
  useLayoutEffect(() => {
    const list = quoteList.current;
    if (list) list.scrollTop = list.scrollHeight;
  }, [latestQuote]);
  return (
    <>
      {codeTip.card}
      {quotes.length > 0 && (
      <ul ref={quoteList} aria-label="Citas del mensaje" className="mx-2 mt-2 max-h-44 space-y-1.5 overflow-y-auto overscroll-contain px-1 py-1">
        {quotes.map((quote) => (
          <li key={quote.id} title={quote.code ? undefined : quote.reply ? `${quote.text}\n\n${quote.reply}` : quote.text}
            className="flex min-w-0 items-center gap-2 rounded-lg bg-slate-50 px-2 py-1.5 text-sm dark:bg-raised">
            <div
              onPointerEnter={quote.code ? (e) => codeTip.show(e.currentTarget, quote) : undefined}
              onPointerLeave={quote.code ? codeTip.hide : undefined}
              className="flex min-w-0 flex-1 items-center gap-2">
              {quote.code ? <>
                <Code weight="thin" aria-hidden="true" className="size-4 shrink-0 text-slate-500 dark:text-muted" />
                <span className="min-w-0 flex-1 truncate font-mono text-xs">{quote.code.path.split("/").pop()}<span className="text-slate-500 dark:text-muted">:{quote.code.start === quote.code.end ? quote.code.start : `${quote.code.start}-${quote.code.end}`}</span>{quote.reply && <span className="ml-2 font-sans text-sm">{quote.reply}</span>}</span>
              </> : quote.zone ? <>
                {quote.zone.files[0] && (
                  <img
                    src={api.attachmentUrl(threadId, quote.zone.files[0])}
                    alt={quote.zone.label}
                    className="size-7 shrink-0 rounded border border-slate-200 object-cover dark:border-border"
                  />
                )}
                <span className="max-w-[40%] shrink-0 truncate text-xs font-medium text-slate-600 dark:text-text-secondary" title={quote.zone.detail ? `${quote.zone.label} (${quote.zone.detail})` : quote.zone.label}>
                  {quote.zone.label}
                </span>
                {quote.reply && <span className="min-w-0 flex-1 truncate text-slate-500 dark:text-muted">{quote.reply}</span>}
              </> : quote.artifact ? <>
                <FileText weight="thin" aria-hidden="true" className="size-4 shrink-0 text-slate-500 dark:text-muted" />
                <span className="max-w-[40%] shrink-0 truncate text-xs font-medium text-slate-600 dark:text-text-secondary" title={quote.artifact.title}>{quote.artifact.title}</span>
                <span className="min-w-0 flex-1 truncate text-slate-500 dark:text-muted">{quote.text}</span>
                {quote.reply && <span className="shrink-0 text-xs text-slate-500 dark:text-muted">Con respuesta</span>}
              </> : <>
                <Quotes weight="thin" aria-hidden="true" className="size-4 shrink-0 text-slate-500 dark:text-muted" />
                <span className="min-w-0 flex-1 truncate">{quote.text}</span>
                {quote.reply && <span className="shrink-0 text-xs text-slate-500 dark:text-muted">Con respuesta</span>}
              </>}
            </div>
            <button type="button" onPointerEnter={quote.code ? codeTip.close : undefined} onClick={() => { codeTip.close(); onRemoveQuotes([quote.id]); }} aria-label={quote.code ? `Quitar referencia ${quote.code.path}` : quote.zone ? `Quitar zona de ${quote.zone.label}` : quote.artifact ? `Quitar cita de ${quote.artifact.title}` : `Quitar cita ${quoteLabel(quote.text)}`}
              className="grid size-6 shrink-0 place-items-center text-slate-500 hover:text-slate-900 dark:text-muted dark:hover:text-white">
              <X weight="regular" className="size-4" />
            </button>
          </li>
        ))}
      </ul>
      )}
    </>
  );
});
