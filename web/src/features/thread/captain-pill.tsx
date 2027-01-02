import { CaretRight, Compass, UsersThree, WarningCircle } from "@phosphor-icons/react";
import { useEffect, useMemo, useRef } from "react";
import { needsAttention, useThreadCaptain } from "../../api/queries/threads";
import { Icon } from "../../components/icon";
import { Switch, popupRow } from "../../components/ui";
import { useAnchor } from "../../lib/anchor";
import { useMobile } from "../../lib/use-mobile";
import { captainCrewSummary, captainPillLabel } from "./captain";

// CaptainPill is what the header says about a captain: its crew and whether
// someone there needs the user. It opens a pop-up with the full status, the
// way to the crew and the switch for the internal activity.
export function CaptainPill({ threadId, status, open, setOpen, showInternal, setShowInternal, onOpenCrew }: {
  threadId: string;
  status?: string;
  open: boolean;
  setOpen: (v: boolean) => void;
  showInternal: boolean;
  setShowInternal: (v: boolean) => void;
  onOpenCrew: () => void;
}) {
  const mobile = useMobile();
  const overview = useThreadCaptain(threadId, { refetchInterval: 5000 });
  const summary = useMemo(() => captainCrewSummary(overview.data?.crew ?? [], needsAttention), [overview.data?.crew]);
  const wrap = useRef<HTMLDivElement>(null);
  const card = useRef<HTMLDivElement>(null);
  useAnchor({ open, trigger: wrap, panel: card, at: mobile ? "bottom" : "bottom-right" });
  useEffect(() => {
    if (!open) return;
    const outside = (e: Event) => { if (!wrap.current?.contains(e.target as Node)) setOpen(false); };
    const escape = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    // A tap inside an embedded page only reaches this window as a loss of focus.
    const blur = () => { if (document.activeElement instanceof HTMLIFrameElement) setOpen(false); };
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("keydown", escape);
    window.addEventListener("blur", blur);
    return () => { document.removeEventListener("pointerdown", outside, true); document.removeEventListener("keydown", escape); window.removeEventListener("blur", blur); };
  }, [open, setOpen]);

  const needsYou = summary.needsYou > 0;
  const tone = needsYou ? "text-warning-text" : summary.working > 0 ? "text-info-text" : "text-slate-600 dark:text-text-secondary";
  const label = `Capitán · ${summary.line}`;
  return (
    <div ref={wrap} className="flex min-w-0 shrink items-center">
      <button type="button" onClick={() => setOpen(!open)} title={label} aria-label={label} aria-haspopup="dialog" aria-expanded={open}
        className={`flex min-w-0 items-center gap-1.5 text-xs font-medium tabular-nums ${mobile
          ? "popup pointer-events-auto h-12 rounded-full px-3 active:bg-slate-100 dark:active:bg-raised"
          : `h-8 rounded-md px-2 hover:bg-slate-100 dark:hover:bg-raised ${open ? "bg-slate-100 dark:bg-raised" : ""}`}`}>
        {/* The narrowest phones keep the room for the words. */}
        <Icon icon={Compass} className="size-4 shrink-0 text-accent-mark max-[24rem]:hidden" />
        <Icon icon={needsYou ? WarningCircle : UsersThree} weight={needsYou ? "fill" : undefined} className={`size-3.5 shrink-0 ${tone}`} />
        <span className={`truncate ${tone}`}>{captainPillLabel(summary)}</span>
      </button>
      {open && (
        <div ref={card} role="dialog" aria-label="Capitán" className="popup notif-in pointer-events-auto fixed z-30 w-[min(20rem,calc(100vw-1rem))] overflow-y-auto p-1 text-sm">
          <div className="px-2 py-2">
            <p className="text-xs text-slate-500 dark:text-muted">Estado del capitán</p>
            <p className="[overflow-wrap:anywhere]">{status || "Sin estado"}</p>
          </div>
          <button type="button" onClick={() => { setOpen(false); onOpenCrew(); }} className={popupRow}>
            <Icon icon={UsersThree} className="size-4 shrink-0 text-slate-500 dark:text-muted" />
            <span className={`min-w-0 flex-1 tabular-nums ${tone}`}>{summary.line}</span>
            <Icon icon={CaretRight} className="size-3.5 shrink-0 text-slate-500 dark:text-muted" />
          </button>
          <div className="flex min-h-11 items-center gap-2 px-2 py-1.5">
            <span className="min-w-0 flex-1">Actividad interna</span>
            <Switch checked={showInternal} onChange={setShowInternal} label="Actividad interna" />
          </div>
        </div>
      )}
    </div>
  );
}
