import { Plus } from "@phosphor-icons/react";
import { useEffect, useRef, useState } from "react";
import { Icon } from "../../components/icon";
import { runCommand, useCommand } from "../../components/shortcuts";
import { useAnchor } from "../../lib/anchor";
import { ComposerMenuSection } from "../composer/composer-menu";
import { composerFrame } from "../composer/composer-styles";
import type { CompactComposerProps } from "../composer/mobile-composer";
import { useOutside } from "../composer/model-picker";

export const artifactPlaceholder = "Escribe aquí…";

// Keep the primary controls in place. On phones a draft or dictation takes
// the full width above them without remounting the field.
export function ArtifactComposer({ form, menu, top, field, model, actions, below, hasBranch, active }: CompactComposerProps) {
  const box = useRef<HTMLDivElement>(null);
  const plus = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const options = useOutside(open, () => setOpen(false));
  useAnchor({ open, trigger: box, panel, at: "top-right", gap: 8 });

  // Shortcuts must work even when their pickers aren't mounted yet.
  const requested = useRef<"model" | "branch" | null>(null);
  const reveal = (command: "model" | "branch") => {
    if (!box.current?.getClientRects().length) return false;
    requested.current = command;
    setOpen(true);
  };
  useCommand("model", () => reveal("model"), !open);
  useCommand("branch", () => reveal("branch"), !open && !!hasBranch);
  useEffect(() => {
    const command = requested.current;
    requested.current = null;
    if (open && command) runCommand(command);
  }, [open]);

  return (
    <div ref={box} className="relative flex min-h-0 flex-col" onKeyDown={(e) => {
      if (open && e.key === "Escape") {
        e.stopPropagation();
        setOpen(false);
        plus.current?.focus();
      }
    }}>
      <form {...form} className={`${composerFrame} flex min-h-0 flex-col !rounded-[1.75rem] dark:!border-border-strong`}>
        {top}
        <div className="grid min-h-0 grid-cols-[auto_minmax(0,1fr)_auto] items-end gap-1 p-1.5 sm:p-[0.4375rem]">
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
                <ComposerMenuSection>{model}</ComposerMenuSection>
                {menu(() => setOpen(false))}
              </div>
            )}
          </div>
          <div onFocus={() => setOpen(false)} className={`relative row-start-1 flex min-h-0 min-w-0 flex-col self-center ${active ? "max-sm:col-span-full max-sm:mx-2 sm:col-start-2" : "col-start-2"}`}>
            {field}
          </div>
          <div className="col-start-3 flex items-center gap-1 max-sm:[&>button]:size-11 max-sm:[&>span>button]:!h-11 max-sm:[&>span>button]:!min-w-11">{actions}</div>
        </div>
        {below}
      </form>
    </div>
  );
}
