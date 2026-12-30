import { BookOpen, Check, PencilSimple } from "@phosphor-icons/react";
import { planNodes } from "./plan-nodes";
import { ImageOrigin } from "./refs";
import { PlanReader } from "./plan-reader";
import { Icon } from "./icon";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { EditorContent } from "@tiptap/react";
import { api, ApiError, type Plan } from "../api/client";
import { useCard, usePlan } from "../api/queries/hooks";
import { qk } from "../api/queries/keys";
import { useAcceptPlan } from "../api/queries/tasks";
import { FollowButton, syncLabel, useDocEditor, useFollowing } from "./doc-editor";
import { useState } from "react";
import type { ThreadView } from "../api/types.gen";
import { LaunchModal, TaskLaunch } from "../features/board/task-launch";
import { Button, ErrorText, prose } from "./ui";

// Reading uses the stored Markdown directly. In the task card, acceptance
// stays below the document and there is no agent to follow.
export function PlanDoc({ taskId, thread, imageThread = thread?.id, reader = false, onAccepted }: { taskId: string; thread?: ThreadView; imageThread?: string; reader?: boolean; onAccepted?: () => void }) {
  const [editing, setEditing] = useState(false);
  const [launch, setLaunch] = useState(false);
  const qc = useQueryClient();
  const plan = usePlan(taskId);
  const p = plan.data;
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

  if (plan.error) return <div className="p-4"><ErrorText error={plan.error} /></div>;
  if (!p) return null;
  const hasContent = !!p.body_md?.trim();
  const acceptButton = hasContent && !p.accepted_at && !editing && (
    <Button onClick={() => accept.mutate()} disabled={accept.isPending || check.isPending}><Icon icon={Check} className="size-4" />Aceptar plan</Button>
  );
  return (
    <div className="flex min-h-full min-w-0 flex-col">
      <div className="sticky top-0 z-10 flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-white px-3 py-2 text-xs text-slate-500 dark:border-border dark:bg-surface">
        <div className="flex flex-wrap items-center gap-2 dark:text-muted">
          {!reader && <>
            <span>{p.revision > 0 ? `Revisión ${p.revision} · ${p.author === "agent" ? "agente" : "tú"}` : "Sin plan"}</span>
            {p.accepted_at && <span className="flex items-center gap-1 text-success-text"><Icon icon={Check} className="size-3.5" />Aceptado</span>}
            {!editing && <FollowButton following={following} onChange={setFollow} />}
          </>}
          {editing && <span aria-live="polite">{syncLabel(doc.state)}</span>}
        </div>
        <div className="ml-auto flex items-center gap-2 text-slate-900 dark:text-text">
          {!reader && !editing && acceptButton}
          {thread && !editing && p.accepted_at && <Button onClick={() => setLaunch(true)}>Implementar</Button>}
          <Button variant="ghost" disabled={accept.isPending || check.isPending || doc.state !== "saved"} onClick={() => { check.reset(); setEditing(!editing); }}>
            <Icon icon={editing ? BookOpen : PencilSimple} className="size-4" />{editing ? "Leer" : "Editar"}
          </Button>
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
      </div> : hasContent ? (
        <PlanReader plan={p} threadId={imageThread} following={following && !reader}
          onCheck={check.isPending || accept.isPending ? undefined : check.mutate} />
      ) : <p className="px-5 py-4 text-sm text-slate-500 dark:text-muted">Pide al agente que escriba el plan o pulsa «Editar» para empezar.</p>}
      {reader && acceptButton && <div className="flex justify-end border-t border-slate-200 px-5 py-3 dark:border-border">{acceptButton}</div>}
      <div className="px-5 pb-3"><ErrorText error={doc.error ?? accept.error} /></div>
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
