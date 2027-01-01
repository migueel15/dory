import { Plus } from "@phosphor-icons/react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Icon } from "../../components/icon";
import { runCommand, useCommand } from "../../components/shortcuts";
import { useAnchor } from "../../lib/anchor";
import { composerFrame } from "../composer/composer-styles";
import type { CompactComposerProps } from "../composer/mobile-composer";
import { useOutside } from "../composer/model-picker";

export const artifactPlaceholder = "Escribe aquí…";

export type ArtifactControls = { response: ReactNode; comment: ReactNode };

// Keep the response beside the field, even when it moves above the toolbar.
export function ArtifactComposer({ form, menu, top, field, controls, model, actions, below, hasBranch, active }: CompactComposerProps & { controls?: ArtifactControls }) {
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

  const fieldPosition = controls
    ? "col-span-full @lg:col-start-2 @lg:col-end-3"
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
          <div ref={options} className="col-start-1">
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
          <div className={`row-start-1 flex min-h-0 min-w-0 items-center self-center ${fieldPosition}`}>
            {controls?.response}
            <div onFocus={() => setOpen(false)} className="relative flex min-h-0 min-w-0 flex-1 flex-col">
              {field}
            </div>
          </div>
          {controls?.comment && <div className="col-start-2 @lg:col-start-3">{controls.comment}</div>}
          <div className="col-start-[-2] flex items-center gap-1 @max-[24rem]:gap-0.5 max-sm:[&>div>button]:size-11 max-sm:[&>button]:size-11 max-sm:[&>span>button]:!h-11 max-sm:[&>span>button]:!min-w-11">
            {model}{actions}
          </div>
        </div>
        {below}
      </form>
    </div>
  );
}
