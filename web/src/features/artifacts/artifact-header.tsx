import { useQueryClient } from "@tanstack/react-query";
import { DotsThree,PencilSimple } from "@phosphor-icons/react";
import { useCallback,useContext,useRef,useState,type ReactNode } from "react";
import { createPortal } from "react-dom";
import { api,type Artifact } from "../../api/client";
import { useCall,useProjects } from "../../api/queries/hooks";
import { qk } from "../../api/queries/keys";
import { ArtifactIcon } from "../../components/artifact-kind";
import { ContextMenu,type ContextAction } from "../../components/context-menu";
import { Icon } from "../../components/icon";
import { Button,ErrorText,iconButton } from "../../components/ui";
import { windowCloseInset } from "../../lib/window-close";
import { PanelBar } from "../thread/panel-bar";

// What the surrounding view gives to any kind of artifact. lead and actions go
// at both ends of its header; top says it fills
// the screen, with the header at the top of the window and the box of the thread
// floating over the bottom. boxed says that box is there, in full screen and in
// a panel that covers the chat; without it the panel has its pill. titled says that its tab or lead already has
// its icon and title, so here they only show to rename it.
export type ArtifactViewProps = { id: string; threadId?: string; lead?: ReactNode; actions?: ReactNode; more?: ContextAction[]; top?: boolean; boxed?: boolean; titled?: boolean };

// floatingRoom is the space under the content for the box that floats over it.
export const floatingRoom = "pb-32";

// ArtifactHeader is the first row of every artifact, whatever its kind: icon,
// title to rename, project, state and version, then the tools of the kind and
// the actions of the view.
export function ArtifactHeader({ a, lead, state, tools, actions, more, top, titled }: Omit<ArtifactViewProps, "id" | "threadId"> & {
  // Missing while it loads.
  a?: Artifact;
  state?: string;
  tools?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const close = useCallback(() => setOpen(false), []);
  const qc = useQueryClient();
  const projects = useProjects();
  const archived = !!a?.archived_at;
  const keep = (next: Artifact) => {
    qc.setQueryData(qk.artifact(next.id), next);
    void qc.invalidateQueries({ queryKey: qk.artifacts() });
  };
  const rename = useCall(async (title: string) => { if (a) keep(await api.artifacts.rename(a.id, title)); });
  const restore = useCall(async () => { if (a) keep(await api.artifacts.restore(a.id)); });
  const project = projects.data?.find((p) => p.id === a?.project_id);
  const projectName = project?.name ?? (a?.project_id ? "Proyecto" : "General");
  const menu = [
    ...(titled && a && !archived ? [{ label: "Cambiar nombre", icon: <Icon icon={PencilSimple} className="size-4" />, run: () => setRenaming(true) }] : []),
    ...(more ?? []),
  ];
  const options = !!menu.length && <>
    <button type="button" ref={trigger} title="Opciones del artefacto" aria-label="Opciones del artefacto"
      aria-haspopup="menu" aria-expanded={open} className={`${iconButton} max-sm:size-11`}
      onPointerDown={(e) => { if (open) e.stopPropagation(); }} onClick={() => setOpen(!open)}>
      <Icon icon={DotsThree} className="size-5" />
    </button>
    {open && <ContextMenu anchor={{ to: trigger, at: "bottom-left" }} actions={menu} onClose={close} label="Opciones del artefacto" />}
  </>;
  const bar = useContext(PanelBar);
  return (
    <>
      {bar?.start && createPortal(lead, bar.start)}
      {bar?.end && createPortal(<>
        {state && <span aria-live="polite" className="max-w-20 truncate text-xs text-slate-500 dark:text-muted">{state}</span>}
        {a && <span className="max-w-40 truncate px-1 text-xs text-slate-500 max-sm:hidden dark:text-muted">{projectName}</span>}
        {actions}{options}
      </>, bar.end)}
      {/* With a bar in the row of the panel this one folds away, but for the field to rename it. */}
      <div inert={!!bar && !renaming} className={`grid shrink-0 transition-[grid-template-rows] duration-[260ms] ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none ${!bar || renaming ? "grid-rows-[1fr]" : "grid-rows-[0fr]"}`}>
      <div className="min-h-0 overflow-hidden">
      <div className={`flex min-h-12 shrink-0 items-center gap-x-2 gap-y-1 border-b border-slate-200 px-3 py-1.5 text-xs text-slate-500 dark:border-border dark:text-muted ${top && !bar ? `bg-white dark:bg-surface max-sm:gap-x-1 max-sm:px-1.5 max-sm:py-1 ${windowCloseInset}` : "flex-wrap"}`}>
        {titled && !renaming ? <>{!bar && lead}<div className="flex-1" /></> : <>
        {!titled && lead}
        <ArtifactIcon kind={a?.kind} />
        <div className={top ? "min-w-0 flex-1" : "contents"}>
          <input key={a?.title} autoFocus={renaming} title={a?.title} defaultValue={a?.title} disabled={!a || archived} aria-label="Título del artefacto" placeholder={a ? "Sin título" : "Cargando…"}
            onFocus={(e) => { if (e.currentTarget.value === "Sin título") e.currentTarget.select(); }}
            onBlur={(e) => { const title = e.target.value.trim(); if (title && title !== a?.title) rename.mutate(title); else e.target.value = a?.title ?? ""; setRenaming(false); }}
            onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); if (e.key === "Escape" && renaming) { e.currentTarget.value = a?.title ?? ""; e.currentTarget.blur(); } }}
            className={`${top ? "block w-full min-w-0" : "min-w-32 flex-1"} -ml-1 truncate rounded bg-transparent px-1.5 py-0.5 text-sm font-semibold text-slate-900 outline-none enabled:hover:bg-slate-100 focus:bg-slate-100 focus:ring-1 focus:ring-slate-300 dark:text-text dark:enabled:hover:bg-raised dark:focus:bg-raised dark:focus:ring-border-strong`} />
          {top && a && <span className="block truncate pl-0.5 sm:hidden" aria-live="polite">{state || projectName}</span>}
        </div>
        </>}
        {!bar && state && <span aria-live="polite" className={top && !titled ? "max-sm:hidden" : undefined}>{state}</span>}
        {!bar && a && <span className={`max-w-40 truncate ${top ? "max-sm:hidden" : ""}`}>{projectName}</span>}
        {!bar && <div className="flex shrink-0 items-center gap-0.5">
          {tools}{actions}
          {options}
        </div>}
      </div>
      </div>
      </div>
      {archived && (
        <p className="m-3 flex shrink-0 items-center gap-3 rounded-md bg-warning-subtle px-3 py-2 text-xs text-warning-text">
          En la papelera.<Button className="text-xs" onClick={() => restore.mutate()} disabled={restore.isPending}>Restaurar</Button>
        </p>
      )}
      <div className="shrink-0 px-3 py-1.5 empty:hidden"><ErrorText error={rename.error ?? restore.error} /></div>
    </>
  );
}
