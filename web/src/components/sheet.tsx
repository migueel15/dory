import { useEffect, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { X } from "@phosphor-icons/react";
import { Icon } from "./icon";

// Sheet is how every selector opens on phones: a panel that slides up from
// the bottom over a dimmed page, full width and scrolled inside.
// A tap on the backdrop closes it. It lives on
// document.body so no transformed or clipped parent can cut it.
export function Sheet({ title, onClose, children, spacious = false }: { title: string; onClose: () => void; children: ReactNode; spacious?: boolean }) {
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = panel.current;
    if (el && !el.contains(document.activeElement)) el.focus();
  }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopPropagation(); onClose(); } };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);
  return createPortal(
    <div data-sheet data-keyboard={spacious ? "pad" : undefined} className="fixed inset-0 z-[70] flex flex-col justify-end">
      <div aria-hidden="true" onClick={onClose} className="absolute inset-0 animate-[sheet-fade_160ms_ease-out] bg-black/40" />
      <div ref={panel} role="dialog" aria-modal="true" aria-label={title} tabIndex={-1}
        className={`relative flex animate-[sheet-up_200ms_ease-out] flex-col border-t border-slate-200 bg-white pb-[env(safe-area-inset-bottom)] shadow-2xl outline-none dark:border-border dark:bg-surface ${spacious ? "h-[min(80dvh,40rem)] min-h-0 rounded-t-2xl" : "max-h-[75dvh] rounded-t-3xl"}`}>
        {spacious ? (
          <div className="flex shrink-0 items-center justify-between py-2 pl-5 pr-3">
            <h2 className="text-lg font-bold">{title}</h2>
            <button type="button" aria-label="Cerrar" onClick={onClose} className="grid size-11 shrink-0 place-items-center text-slate-500 dark:text-muted">
              <Icon icon={X} className="size-5" aria-hidden="true" />
            </button>
          </div>
        ) : <>
          <div aria-hidden="true" className="mx-auto mt-2.5 h-1 w-10 shrink-0 rounded-full bg-slate-300 dark:bg-border" />
          <h2 className="shrink-0 px-5 pb-2 pt-3 text-sm font-semibold text-slate-500 dark:text-muted">{title}</h2>
        </>}
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 pb-3">{children}</div>
      </div>
    </div>,
    document.body,
  );
}
