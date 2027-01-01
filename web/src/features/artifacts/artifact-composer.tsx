import { ChatCircle, Plus } from "@phosphor-icons/react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Icon } from "../../components/icon";
import { runCommand, useCommand } from "../../components/shortcuts";
import { useAnchor } from "../../lib/anchor";
import { composerFrame } from "../composer/composer-styles";
import type { CompactComposerProps } from "../composer/mobile-composer";
import { useArtifactActions } from "./artifact-actions";
import { useOutside } from "../composer/model-picker";

export const artifactPlaceholder = "Escribe aquí…";

export const artifactControl = "relative grid size-11 shrink-0 place-items-center rounded-full text-slate-600 hover:bg-slate-100 sm:size-9 dark:text-text-secondary dark:hover:bg-raised aria-expanded:bg-accent-subtle aria-expanded:text-accent-text aria-pressed:bg-accent-subtle aria-pressed:text-accent-text";

// Keep the response beside the field, even when it moves above the toolbar.
export function ArtifactComposer({ form, menu, top, field, response, model, actions, below, hasBranch }: CompactComposerProps & { response?: ReactNode }) {
  const comment = useArtifactActions();
  const label = comment.active ? "Dejar de comentar" : "Comentar una zona";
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
        <div className="grid min-h-0 grid-cols-[auto_minmax(0,1fr)_auto] items-end gap-x-1 p-1.5 sm:p-[0.4375rem] @lg:grid-cols-[auto_minmax(0,1fr)_auto_auto]">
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
          <div className="col-span-full row-start-1 flex min-h-0 min-w-0 items-center self-center @lg:col-start-2 @lg:col-end-3">
            {response}
            <div onFocus={() => setOpen(false)} className="relative flex min-h-0 min-w-0 flex-1 flex-col">
              {field}
            </div>
          </div>
          <button type="button" onClick={() => comment.setActive(!comment.active)} aria-pressed={comment.active}
            title={label} aria-label={label} className={`${artifactControl} col-start-2 @lg:col-start-3`}>
            <Icon icon={ChatCircle} weight={comment.active ? "fill" : "regular"} className="size-5" />
          </button>
          <div className="col-start-[-2] flex items-center gap-1 @max-[24rem]:gap-0.5 max-sm:[&>div>button]:size-11 max-sm:[&>button]:size-11 max-sm:[&>span>button]:!h-11 max-sm:[&>span>button]:!min-w-11">
            {model}{actions}
          </div>
        </div>
        {below}
      </form>
    </div>
  );
}
