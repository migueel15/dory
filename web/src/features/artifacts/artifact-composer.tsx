import { ChatCircle, Plus } from "@phosphor-icons/react";
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { Icon } from "../../components/icon";
import { runCommand, useCommand } from "../../components/shortcuts";
import { useAnchor } from "../../lib/anchor";
import { composerFrame } from "../composer/composer-styles";
import type { CompactComposerProps } from "../composer/mobile-composer";
import { useArtifactActions } from "./artifact-actions";
import { useOutside } from "../composer/model-picker";

export const artifactPlaceholder = "Escribe aquí…";

export const artifactControl = "relative grid h-10 w-11 shrink-0 place-items-center rounded-full text-slate-600 hover:bg-slate-200 sm:size-9 dark:text-text-secondary dark:hover:bg-hover aria-expanded:text-accent-text aria-pressed:bg-accent-subtle aria-pressed:text-accent-text";

// ArtifactAnswer is the last answer of the thread, which unfolds over the box.
export type ArtifactAnswer = { open: boolean; content: ReactNode };

// The artifact covers the chat, so the box is a single line and what goes around
// the message sits on a tab behind it, which grows upwards with the answer.
export function ArtifactComposer({ form, menu, target, top, field, active, response, answer, model, actions, below, hasBranch }: CompactComposerProps & { response?: ReactNode; answer?: ArtifactAnswer }) {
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

  const onKeyDown = (e: KeyboardEvent) => {
    if (!open || e.key !== "Escape") return;
    e.stopPropagation();
    setOpen(false);
    plus.current?.focus();
  };
  const more = (
    <div ref={options}>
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
  );
  const tools = "flex items-center gap-1 @max-[24rem]:gap-0.5 max-sm:[&>div>button]:size-11 max-sm:[&>button]:size-11 max-sm:[&>span>button]:!h-11 max-sm:[&>span>button]:!min-w-11";

  return (
    <div ref={box} className="@container relative flex min-h-0 flex-col" onKeyDown={onKeyDown}>
      <div className="relative mx-3.5 -mb-5 flex min-h-15 shrink-[100] flex-col rounded-t-[1.125rem] border border-b-0 border-slate-200 bg-slate-100 pb-5 shadow-[0_-6px_18px_-10px_rgb(0_0_0/0.25)] sm:mx-5 dark:border-border-strong dark:bg-raised">
        {answer && (
          <div className={`grid min-h-0 transition-[grid-template-rows] duration-[240ms] ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none ${answer.open ? "grid-rows-[1fr]" : "grid-rows-[0fr]"}`}>
            <div inert={!answer.open} className="flex min-h-0 flex-col overflow-hidden">{answer.content}</div>
          </div>
        )}
        <div className="flex h-10 shrink-0 items-center pl-3 pr-1">
          <div className="flex min-w-0 flex-1 items-center">{target}</div>
          <button type="button" onClick={() => comment.setActive(!comment.active)} aria-pressed={comment.active}
            title={label} aria-label={label} className={artifactControl}>
            <Icon icon={ChatCircle} weight={comment.active ? "fill" : "regular"} className="size-5" />
          </button>
          {response}
        </div>
      </div>
      <form {...form} className={`${composerFrame} flex min-h-0 flex-col !rounded-[1.75rem] dark:!border-border-strong`}>
        {top}
        {/* In a narrow box the field of a draft takes a line of its own, over the buttons. */}
        <div className="flex min-h-0 flex-wrap items-end gap-x-1 p-1.5 sm:p-[0.4375rem]">
          {more}
          <div onFocus={() => setOpen(false)} className={`relative flex min-h-0 min-w-0 flex-1 flex-col self-center ${active ? "@max-lg:-order-1 @max-lg:mb-0.5 @max-lg:basis-full @max-lg:px-1.5 @max-lg:pt-0.5" : ""}`}>{field}</div>
          <div className={`${tools} ml-auto`}>{model}{actions}</div>
        </div>
        {below}
      </form>
    </div>
  );
}
