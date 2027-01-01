import { Plus } from "@phosphor-icons/react";
import { useEffect, useRef, useState } from "react";
import { Icon } from "../../components/icon";
import { runCommand, useCommand } from "../../components/shortcuts";
import { useAnchor } from "../../lib/anchor";
import { composerFrame } from "../composer/composer-styles";
import type { CompactComposerProps } from "../composer/mobile-composer";
import { useOutside } from "../composer/model-picker";

export const artifactPlaceholder = "Escribe aquí…";

// Keep the primary controls in place. On phones a draft or dictation takes
// the full width above them without remounting the field.
export function ArtifactComposer({ form, menu, top, field, controls, model, actions, below, hasBranch, active }: CompactComposerProps) {
  const box = useRef<HTMLDivElement>(null);
  const plus = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const options = useOutside(open, () => setOpen(false));
  useAnchor({ open, trigger: box, panel, at: "top-right", gap: 8 });

  // The branch picker only mounts when the menu is open.
  const requested = useRef(false);
  useCommand("branch", () => {
    if (!box.current?.getClientRects().length) return false;
    requested.current = true;
    setOpen(true);
  }, !open && !!hasBranch);
  useEffect(() => {
    if (open && requested.current) runCommand("branch");
    requested.current = false;
  }, [open]);

  // A linked thread gets a single toolbar under the text on small screens.
  // At the narrowest widths the + goes beside the field to keep both labels.
  const fieldPosition = controls
    ? "col-span-full mx-2 @max-[22rem]:col-start-2 @max-[22rem]:col-end-4 @lg:col-start-2 @lg:col-end-3 @lg:mx-0"
    : active ? "max-sm:col-span-full max-sm:mx-2 sm:col-start-2" : "col-start-2";
  return (
    <div ref={box} className="@container relative flex min-h-0 flex-col" onKeyDown={(e) => {
      if (open && e.key === "Escape") {
        e.stopPropagation();
        setOpen(false);
        plus.current?.focus();
      }
    }}>
      <form {...form} className={`${composerFrame} flex min-h-0 flex-col !rounded-[1.75rem] dark:!border-border-strong`}>
        {top}
        <div className={`grid min-h-0 grid-cols-[auto_minmax(0,1fr)_auto] items-end gap-x-1 p-1.5 sm:p-[0.4375rem] ${controls ? "@lg:grid-cols-[auto_minmax(0,1fr)_auto_auto]" : ""}`}>
          <div ref={options} className={`col-start-1 ${controls ? "@max-[22rem]:row-start-1" : ""}`}>
            <button type="button" ref={plus} title="Opciones de mensaje" aria-label="Opciones de mensaje" aria-expanded={open}
              onClick={() => { plus.current?.focus({ preventScroll: true }); setOpen(!open); }}
              className="grid size-11 place-items-center rounded-full bg-slate-100 text-slate-600 hover:bg-slate-200 sm:size-9 dark:bg-raised dark:text-text-secondary dark:hover:bg-hover">
              <Icon icon={Plus} className={`size-5 transition-transform duration-150 motion-reduce:transition-none ${open ? "rotate-45" : ""}`} />
            </button>
            {open && (
              <div ref={panel} role="group" aria-label="Opciones de mensaje"
                onKeyDown={(e) => { if (e.key === "Enter" && e.target instanceof HTMLInputElement) e.preventDefault(); }}
                className="popup fixed z-40 w-72 max-w-[calc(100vw-2rem)] overflow-y-auto overscroll-contain p-1">
                {menu(() => setOpen(false))}
              </div>
            )}
          </div>
          <div onFocus={() => setOpen(false)} className={`relative row-start-1 flex min-h-0 min-w-0 flex-col self-center ${fieldPosition}`}>
            {field}
          </div>
          {controls && <div className="col-start-2 flex min-w-0 items-center @max-[22rem]:col-span-2 @max-[22rem]:col-start-1 @lg:col-start-3">{controls}</div>}
          <div className="col-start-[-2] flex items-center gap-1 @max-[24rem]:gap-0.5 max-sm:[&>div>button]:size-11 max-sm:[&>button]:size-11 max-sm:[&>span>button]:!h-11 max-sm:[&>span>button]:!min-w-11">
            {model}{actions}
          </div>
        </div>
        {below}
      </form>
    </div>
  );
}
