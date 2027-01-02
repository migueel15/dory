import { ArrowRight,CaretDown,CaretUp,ChatCircle,Check,Plus } from "@phosphor-icons/react";
import { useRef,useState,type ReactNode } from "react";
import type { Artifact,Thread } from "../../api/client";
import { ArtifactIcon } from "../../components/artifact-kind";
import { Icon } from "../../components/icon";
import { popupRow } from "../../components/ui";
import { useAnchor } from "../../lib/anchor";
import { useMobile } from "../../lib/use-mobile";
import type { Tokens } from "../composer/token-text";
import { useOutside } from "../composer/model-picker";
import type { ActivePdfContext } from "./pdf-page-chip";

export const NEW_THREAD = "new";
export type BoxDraft = { text: string; tokens: Tokens };
// What the message box lets its target row do: take the draft to another box,
// unless it holds something that only works in its thread.
export type TargetBox = { locked: boolean; take: () => BoxDraft };

// ArtifactTarget is what the tab of the box says: where the message goes or,
// inside a thread, what it is about. What the agent does goes beside it, or
// takes its place on phones, where there is room for one thing.
export function ArtifactTarget({ artifact, pdf, status, children }: { artifact: Artifact; pdf: ActivePdfContext | null; status?: { text: string; quiet: boolean; open: () => void }; children?: ReactNode }) {
  const mobile = useMobile();
  const news = status && (
    <button type="button" onClick={status.open} className={`flex h-10 min-w-0 items-center gap-1.5 text-left text-[0.8125rem] max-sm:w-full sm:max-w-[50%] sm:shrink-0 sm:px-2 ${status.quiet ? "text-slate-600 dark:text-text-secondary" : "font-medium"}`}>
      <span role="status" className="truncate">{status.text}</span>
      {!status.quiet && <Icon icon={CaretUp} className="size-3 shrink-0" />}
    </button>
  );
  if (mobile && news) return news;
  return <>
    <div className="flex min-w-0 flex-1 items-center">
      {children || (
        <span className="flex min-w-0 items-center gap-1.5 text-[0.8125rem] text-slate-600 dark:text-text-secondary" title={`El mensaje se refiere a «${artifact.title}»`}>
          <ArtifactIcon kind={artifact.kind} className="size-3.5" />
          <span className="truncate">{artifact.title}</span>
          {pdf && <span className="shrink-0 tabular-nums">· p. {pdf.page}</span>}
        </span>
      )}
    </div>
    {news}
  </>;
}

// ThreadTarget chooses the thread that gets the message: one linked to the
// artifact or a new one.
export function ThreadTarget({ threads, value, locked, onChange, onOpen }: { threads: Thread[]; value: string; locked: boolean; onChange: (target: string) => void; onOpen: (threadId: string) => void }) {
  const [open, setOpen] = useState(false);
  const panel = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const root = useOutside(open, () => setOpen(false));
  useAnchor({ open, trigger: root, panel, at: "top-right", gap: 8 });
  const current = threads.find((t) => t.id === value);
  const label = current ? current.title || "Hilo" : "Nuevo hilo";
  const pick = (run: () => void) => { setOpen(false); run(); };
  const option = (id: string, text: string, icon: typeof Plus) => (
    <button key={id} type="button" role="menuitemradio" aria-checked={id === value} disabled={locked && id !== value}
      onClick={() => pick(() => { if (id !== value) onChange(id); })} className={`${popupRow} disabled:opacity-50`}>
      <Icon icon={icon} className="size-3.5 shrink-0 text-slate-500 dark:text-muted" />
      <span className="min-w-0 flex-1 truncate">{text}</span>
      {id === value && <Icon icon={Check} className="size-3.5 shrink-0" />}
    </button>
  );
  return (
    <div ref={root} className="-ml-1 min-w-0" onKeyDown={(e) => {
      if (!open || e.key !== "Escape") return;
      e.stopPropagation();
      setOpen(false);
      button.current?.focus();
    }}>
      <button ref={button} type="button" title={`Se envía a: ${label}`} aria-label={`Hilo de destino: ${label}`} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}
        className="flex h-7 max-w-full items-center gap-1.5 rounded-full px-1 text-[0.8125rem] font-medium text-slate-700 hover:bg-slate-200 aria-expanded:bg-slate-200 max-sm:h-10 dark:text-text-secondary dark:hover:bg-hover dark:aria-expanded:bg-hover">
        <Icon icon={current ? ChatCircle : Plus} className="size-3.5 shrink-0" />
        <span className="truncate">{label}</span>
        <Icon icon={CaretDown} className="size-3 shrink-0" />
      </button>
      {open && (
        <div ref={panel} role="menu" aria-label="Hilo de destino" className="popup fixed z-40 w-72 max-w-[calc(100vw-2rem)] overflow-hidden p-1 text-sm">
          <div className="px-2 py-1.5 text-[0.6875rem] font-medium text-slate-500 dark:text-muted">Enviar a</div>
          <div className="max-h-60 overflow-y-auto">{threads.map((t) => option(t.id, t.title || "Hilo", ChatCircle))}</div>
          {option(NEW_THREAD, "Nuevo hilo", Plus)}
          {locked && <p className="px-2 py-1.5 text-xs text-slate-500 dark:text-muted">Envía o quita los comentarios y adjuntos para cambiar de hilo.</p>}
          {current && (
            <div className="mt-1 border-t border-slate-200 pt-1 dark:border-border">
              <button type="button" role="menuitem" onClick={() => pick(() => onOpen(current.id))} className={popupRow}>
                <Icon icon={ArrowRight} className="size-3.5 shrink-0 text-slate-500 dark:text-muted" />Ir al hilo
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
