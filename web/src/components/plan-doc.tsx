import { BookOpen, Check, Crosshair, DotsThreeVertical, GitDiff, PencilSimple } from "@phosphor-icons/react";
import { planNodes } from "./plan-nodes";
import { ImageOrigin } from "./refs";
import { PlanDiff, planRevisionLabel } from "./plan-history";
import { PlanReader } from "./plan-reader";
import { Icon } from "./icon";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { EditorContent } from "@tiptap/react";
import { api, ApiError, type Plan } from "../api/client";
import { useCard, usePlan } from "../api/queries/hooks";
import { qk } from "../api/queries/keys";
import { useAcceptPlan, useUnacceptPlan } from "../api/queries/tasks";
import { syncLabel, useDocEditor, useFollowing } from "./doc-editor";
import { useEffect, useRef, useState } from "react";
import type { ThreadView } from "../api/types.gen";
import { LaunchModal, TaskLaunch } from "../features/board/task-launch";
import { Button, ErrorText, iconButton, Notice, prose, Select } from "./ui";

// Only the current plan can be edited or accepted. History is read-only.
export function PlanDoc({ taskId, thread, imageThread = thread?.id, reader = false, onAccepted }: { taskId: string; thread?: ThreadView; imageThread?: string; reader?: boolean; onAccepted?: () => void }) {
  // null tracks the latest revision; a number pins an older revision in read-only mode.
  const [selectedRevision, setSelectedRevision] = useState<number | null>(null);
  const [showDiff, setShowDiff] = useState(false);
  const [editing, setEditing] = useState(false);
  const [launch, setLaunch] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!menuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) setMenuOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [menuOpen]);
  const qc = useQueryClient();
  const plan = usePlan(taskId);
  const p = plan.data;
  const activeRevision = selectedRevision ?? p?.revision ?? 0;
  const isCurrent = !p || activeRevision === p.revision;
  const history = useQuery({
    queryKey: qk.planHistory(taskId, activeRevision, p?.updated_at ?? ""),
    queryFn: () => api.planHistory(taskId, activeRevision),
    enabled: !!p && p.revision > 0 && !editing,
    placeholderData: keepPreviousData,
  });
  const [following, setFollow] = useFollowing();
  const stored = (n: Plan) => ({ revision: n.revision, author: n.author, body: n.body_md });
  const keep = (next: Plan) => {
    qc.setQueryData<Plan>(qk.planDoc(taskId), current => current && current.revision > next.revision ? current : next);
    void qc.invalidateQueries({ queryKey: qk.card(taskId) });
    void qc.invalidateQueries({ queryKey: qk.plans(taskId), exact: true });
    void qc.invalidateQueries({ queryKey: qk.board() });
  };
  const doc = useDocEditor(editing && p ? stored(p) : undefined, false, {
    extensions: planNodes,
    delay: 700,
    save: async (body, revision) => {
      const next = await api.savePlan(taskId, { body_md: body, revision });
      keep(next);
      return stored(next);
    },
    fetch: async () => stored(await qc.fetchQuery({ queryKey: qk.planDoc(taskId), queryFn: () => api.plan(taskId), staleTime: 0 })),
  });
  // Toggle exactly one character in the revision the user saw. Never replay a
  // stale click at the same offset after somebody else has changed the plan.
  const check = useMutation({
    mutationFn: ({ plan: { body_md, revision }, at }: { plan: Plan; at: number }) => api.savePlan(taskId, {
      body_md: body_md.slice(0, at) + (body_md[at] === " " ? "x" : " ") + body_md.slice(at + 1), revision,
    }),
    onSuccess: keep,
    onError: error => { if (error instanceof ApiError && error.status === 409) void plan.refetch(); },
  });
  const accept = useAcceptPlan(taskId, {
    onSuccess: ({ plan }) => { keep(plan); onAccepted?.(); },
  });
  const unaccept = useUnacceptPlan(taskId, {
    onSuccess: ({ plan }) => keep(plan),
  });

  if (plan.error) return <div className="p-4"><ErrorText error={plan.error} /></div>;
  if (!p) return null;
  const busy = accept.isPending || unaccept.isPending || check.isPending || doc.state !== "saved";
  const hasContent = !!p.body_md?.trim();
  const historyData = history.data;
  const historyLoading = history.isPending && !historyData;
  const historyRefreshing = history.isPlaceholderData;
  const versions = historyData?.revisions.length
    ? historyData.revisions
    : p.revision > 0 ? [{ revision: p.revision, author: p.author, saved_at: p.updated_at }] : [];
  const canDiff = (historyData?.from ?? 0) > 0 || activeRevision > 1;
  const acceptButton = hasContent && !p.accepted_at && (
    <Button onClick={() => accept.mutate()} disabled={busy || editing}><Icon icon={Check} className="size-4" />Aceptar plan</Button>
  );
  return (
    <div className="@container flex min-h-full w-full min-w-0 flex-col overflow-x-hidden">
      <div className="sticky top-0 z-10 flex w-full min-w-0 items-center gap-1 border-b border-slate-200 bg-white px-2.5 py-1.5 text-xs dark:border-border dark:bg-surface @[540px]:gap-1.5 @[540px]:px-3 @[540px]:py-2">
        {p.revision > 0 ? (
          <Select borderless ariaLabel="Revisión del plan" className="w-auto shrink-0"
            value={String(activeRevision)} disabled={busy || editing}
            placeholder={planRevisionLabel(activeRevision, p.author, isCurrent)}
            onChange={v => {
              const next = Number(v);
              setSelectedRevision(next === p.revision ? null : next);
            }}
            options={versions.map(v => ({
              value: String(v.revision),
              label: planRevisionLabel(v.revision, v.author, v.revision === p.revision),
            }))} />
        ) : <span className="text-slate-500 dark:text-muted">Sin plan</span>}
        <div className="hidden items-center gap-1.5 @[540px]:flex">
          {p.revision > 0 && canDiff && (
            <Button variant="bare" aria-pressed={showDiff} disabled={editing}
              aria-label="Ver cambios respecto a la revisión anterior"
              title="Ver cambios respecto a la revisión anterior"
              className={showDiff ? "bg-slate-100 text-slate-900 dark:bg-raised dark:text-white" : undefined}
              onClick={() => setShowDiff(v => !v)}>
              <Icon icon={GitDiff} className="size-4" />
              <span>Cambios</span>
              {!historyLoading && historyData && historyData.from > 0 && (
                <span className="flex items-center gap-1 tabular-nums">
                  <span className="text-success-text">+{historyData.added}</span>
                  <span className="text-danger-text">−{historyData.removed}</span>
                </span>
              )}
            </Button>
          )}
          {!reader && isCurrent && !showDiff && !editing && (
            <Button variant="bare" aria-pressed={following}
              aria-label={following ? "Dejar de seguir al agente" : "Seguir al agente"}
              title={following ? "Siguiendo al agente: la vista va a cada cambio. Pulsa para dejar de seguirlo" : "Seguir al agente: llevar la vista a cada cambio"}
              className={following ? "bg-slate-100 text-slate-900 dark:bg-raised dark:text-white" : undefined}
              onClick={() => setFollow(!following)}>
              <Icon icon={Crosshair} weight={following ? "bold" : "regular"} className="size-4" />
              <span>Seguir</span>
            </Button>
          )}
        </div>
        <div className="ml-auto flex shrink-0 items-center gap-1.5 @[540px]:gap-2">
          {isCurrent ? <>
            {editing && doc.state !== "saved" && (
              <span aria-live="polite" className="text-slate-500 dark:text-muted">{syncLabel(doc.state)}</span>
            )}
            <span className="hidden @[540px]:inline-flex">
              <button type="button" className={iconButton}
                title={editing ? "Leer plan" : "Editar plan"}
                aria-label={editing ? "Leer plan" : "Editar plan"}
                disabled={busy}
                onClick={() => {
                  if (editing) { setEditing(false); return; }
                  check.reset();
                  setShowDiff(false);
                  setEditing(true);
                }}>
                <Icon icon={editing ? BookOpen : PencilSimple} className="size-4" />
              </button>
            </span>
            {acceptButton}
            {p.accepted_at && (
              <span className="hidden @[540px]:inline-flex">
                <Button variant="bare" disabled={busy || editing}
                  title="Plan aceptado. Pulsa para volver a revisarlo"
                  className="text-success-text hover:text-slate-900 dark:hover:text-white"
                  onClick={() => unaccept.mutate()}>
                  <Icon icon={Check} className="size-3.5" />Aceptado
                </Button>
              </span>
            )}
            {thread && p.accepted_at && (
              <Button disabled={busy || editing} onClick={() => setLaunch(true)}>Implementar</Button>
            )}
            <div ref={menuRef} className="relative @[540px]:hidden">
              <button type="button" className={iconButton} aria-label="Más opciones del plan" aria-expanded={menuOpen}
                onClick={() => setMenuOpen(v => !v)}>
                <Icon icon={DotsThreeVertical} className="size-4" />
              </button>
              {menuOpen && (
                <div className="absolute right-0 top-full z-30 mt-1 w-48 rounded-lg border border-slate-200 bg-white p-1 shadow-xl dark:border-border-strong dark:bg-surface">
                  <button type="button" disabled={busy}
                    onClick={() => {
                      setMenuOpen(false);
                      if (editing) { setEditing(false); return; }
                      check.reset();
                      setShowDiff(false);
                      setEditing(true);
                    }}
                    className="flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-40 dark:text-text-secondary dark:hover:bg-raised">
                    <Icon icon={editing ? BookOpen : PencilSimple} className="size-4 shrink-0" />
                    {editing ? "Leer plan" : "Editar plan"}
                  </button>
                  {p.revision > 0 && canDiff && !editing && (
                    <button type="button"
                      onClick={() => { setMenuOpen(false); setShowDiff(v => !v); }}
                      className="flex w-full items-center justify-between gap-2 rounded-md px-2.5 py-2 text-left text-xs font-medium text-slate-700 hover:bg-slate-100 dark:text-text-secondary dark:hover:bg-raised">
                      <span className="flex items-center gap-2"><Icon icon={GitDiff} className="size-4 shrink-0" />{showDiff ? "Ver plan" : "Ver cambios"}</span>
                      {!historyLoading && historyData && historyData.from > 0 && (
                        <span className="flex items-center gap-1 tabular-nums">
                          <span className="text-success-text">+{historyData.added}</span>
                          <span className="text-danger-text">−{historyData.removed}</span>
                        </span>
                      )}
                    </button>
                  )}
                  {!reader && !showDiff && !editing && (
                    <button type="button"
                      onClick={() => { setMenuOpen(false); setFollow(!following); }}
                      className="flex w-full items-center justify-between gap-2 rounded-md px-2.5 py-2 text-left text-xs font-medium text-slate-700 hover:bg-slate-100 dark:text-text-secondary dark:hover:bg-raised">
                      <span className="flex items-center gap-2"><Icon icon={Crosshair} className="size-4 shrink-0" />Seguir al agente</span>
                      {following && <Icon icon={Check} className="size-3.5 text-accent-text" />}
                    </button>
                  )}
                  {p.accepted_at && !editing && (
                    <button type="button" disabled={busy}
                      onClick={() => { setMenuOpen(false); unaccept.mutate(); }}
                      className="flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-xs font-medium text-success-text hover:bg-slate-100 disabled:opacity-40 dark:hover:bg-raised">
                      <Icon icon={Check} className="size-4 shrink-0" />
                      Aceptado · Volver a revisar
                    </button>
                  )}
                </div>
              )}
            </div>
          </> : (
            <Button variant="ghost" onClick={() => { setSelectedRevision(null); setShowDiff(false); }}>Volver a la actual</Button>
          )}
        </div>
      </div>
      {thread && launch && p.accepted_at && <ImplementPlan thread={thread} taskId={taskId} onClose={() => setLaunch(false)} />}
      {check.error instanceof ApiError && check.error.status === 409
        ? <p role="alert" className="px-3 py-2 text-sm text-warning-text">El plan ha cambiado. Revisa la casilla y vuelve a marcarla.</p>
        : <ErrorText error={check.error} />}
      {doc.notice && (
        <p className="m-3 mb-0 flex flex-wrap items-center gap-2 rounded-md bg-warning-subtle px-3 py-2 text-xs text-warning-text">
          {doc.notice}
          <button type="button" className="underline" onClick={doc.dismiss}>Entendido</button>
        </p>
      )}
      {editing ? <div className="relative flex-1">
        {doc.empty && <p className="pointer-events-none absolute left-3 top-3 text-sm text-slate-500 dark:text-muted">Escribe el plan o pide al agente que lo escriba. Usa «# » para títulos, «- » para listas y «[] » para casillas.</p>}
        <ImageOrigin.Provider value={{ thread: imageThread }}>
          <EditorContent editor={doc.editor} data-doc-editor data-panel-focus className={`${prose} plan-editor mx-auto w-full max-w-[80ch] p-3 [&_td]:min-w-16 [&_th]:min-w-16`} />
        </ImageOrigin.Provider>
      </div> : showDiff ? (
        history.error ? <div className="p-3"><ErrorText error={history.error} /></div>
        : historyLoading ? <Notice loading />
        : historyData && historyData.from > 0 ? <div className={historyRefreshing ? "opacity-60 transition-opacity" : undefined}>
          <p className="border-b border-slate-100 px-3 py-1.5 text-xs tabular-nums text-slate-500 dark:border-border dark:text-muted">
            Cambios de R{historyData.from} a R{activeRevision}
          </p>
          <PlanDiff diff={historyData.diff} from={historyData.from} to={activeRevision} />
        </div> : <p className="px-3 pt-3 text-xs text-slate-500 dark:text-muted">
          {activeRevision === 1 ? "Primera revisión del plan." : "No se conservan revisiones anteriores en este nodo."}
        </p>
      ) : !isCurrent ? (
        history.error ? <div className="p-3"><ErrorText error={history.error} /></div>
        : historyLoading ? <Notice loading />
        : historyData ? <div className={historyRefreshing ? "opacity-60 transition-opacity" : undefined}>
          <PlanReader plan={{ ...p, revision: activeRevision, body_md: historyData.body_md }} threadId={imageThread} following={false} />
        </div> : null
      ) : hasContent ? (
        <PlanReader plan={p} threadId={imageThread} following={following && !reader}
          selectable={!!thread}
          onCheck={check.isPending || accept.isPending || unaccept.isPending ? undefined : check.mutate} />
      ) : <p className="px-5 py-4 text-sm text-slate-500 dark:text-muted">Pide al agente que escriba el plan o pulsa «Editar» para empezar.</p>}
      <div className="px-5 pb-3"><ErrorText error={doc.error ?? accept.error ?? unaccept.error} /></div>
    </div>
  );
}

function ImplementPlan({ thread, taskId, onClose }: { thread: ThreadView; taskId: string; onClose: () => void }) {
  const card = useCard(taskId);
  const [here, setHere] = useState(!thread.archived_at && !thread.running && !thread.state_stale);
  return <LaunchModal title="Implementar plan" onClose={onClose}>
    <fieldset className="mb-4 grid w-fit grid-cols-2 rounded-lg bg-slate-100 p-1 dark:bg-canvas">
      <legend className="sr-only">Dónde implementar el plan</legend>
      {["Este hilo", "Hilo nuevo"].map((label, index) => {
        const selected = here === (index === 0);
        return <label key={label} className="relative cursor-pointer">
          <input type="radio" name="implementation-target" value={index} checked={selected}
            onChange={() => setHere(index === 0)} className="peer sr-only" />
          <span className="flex items-center justify-center rounded-md px-3 py-1.5 text-sm text-slate-500 peer-checked:bg-white peer-checked:font-medium peer-checked:text-slate-900 peer-focus-visible:outline-2 dark:text-muted dark:peer-checked:bg-raised dark:peer-checked:text-white">
            {label}
          </span>
        </label>;
      })}
    </fieldset>
    {card.data && <TaskLaunch key={here ? thread.id : "new"} action="implement" task={card.data}
      current={here ? thread : undefined} onClose={onClose}
      blocked={card.data.blockers.length ? "Resuelve las dependencias para implementar." : undefined} />}
    <ErrorText error={card.error} />
  </LaunchModal>;
}
