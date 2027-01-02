import { CaretDown,ChatCircle,Plus } from "@phosphor-icons/react";
import { useEffect,useRef,useState } from "react";
import type { Thread } from "../../api/client";
import { Icon } from "../../components/icon";
import { iconButton,popupRow } from "../../components/ui";
import { useAnchor } from "../../lib/anchor";

// LinkedThreadsMenu lists the threads of an artifact, to go to one or start another.
export function LinkedThreadsMenu({ threads, onSelect, onNew }: { threads: Thread[]; onSelect: (threadId: string) => void; onNew?: () => void }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  useAnchor({ open, trigger: ref, panel, at: "bottom-left" });

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        className={`${iconButton} gap-1 px-2 text-sm font-medium max-sm:h-11`}
        title="Hilos vinculados"
        aria-label="Hilos vinculados"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        Hilos<Icon icon={CaretDown} className="size-3.5" />
      </button>
      {open && (
        <div
          ref={panel}
          role="menu"
          aria-label="Hilos vinculados"
          className="popup fixed z-30 w-64 overflow-hidden p-1"
        >
          <div className="px-2 py-1.5 text-[0.6875rem] font-medium text-slate-500 dark:text-muted">Hilos vinculados</div>
          <div className="max-h-60 overflow-y-auto">
            {threads.map((t) => (
              <button
                key={t.id}
                type="button"
                role="menuitem"
                onClick={() => { setOpen(false); onSelect(t.id); }}
                className={popupRow}
              >
                <Icon icon={ChatCircle} className="size-3.5 shrink-0 text-slate-500 dark:text-muted" />
                <span className="min-w-0 flex-1 truncate">{t.title || "Hilo"}</span>
              </button>
            ))}
          </div>
          {onNew && (
            <div className="mt-1 border-t border-slate-200 pt-1 dark:border-border">
              <button
                type="button"
                role="menuitem"
                onClick={() => { setOpen(false); onNew(); }}
                className={`${popupRow} text-slate-500 dark:text-muted`}
              >
                <Icon icon={Plus} className="size-3.5 shrink-0" />
                <span>Nuevo hilo</span>
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
