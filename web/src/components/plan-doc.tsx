import { Check } from "@phosphor-icons/react";
import { Icon } from "./icon";
import { useQueryClient } from "@tanstack/react-query";
import { EditorContent } from "@tiptap/react";
import { api,type Plan } from "../api/client";
import { useCard, usePlan } from "../api/queries/hooks";
import { qk } from "../api/queries/keys";
import { useAcceptPlan } from "../api/queries/tasks";
import { FollowButton,syncLabel,useDocEditor,useFollowing } from "./doc-editor";
import { useState } from "react";
import type { ThreadView } from "../api/types.gen";
import { LaunchModal, TaskLaunch } from "../features/board/task-launch";
import { Button,ErrorText,prose } from "./ui";

// PlanDoc shows the plan of a task: one Markdown document that the user and
// the agents edit. It is edited in place already rendered (headings, lists and
// checkboxes as you type "# ", "- " or "[] "), saved by itself, and follows the
// agent's edits live: each block that changes is marked and, with "Seguir" on,
// the view goes there before the change is shown.
// In the task card (reader) there is no agent to follow: the bar is left out
// and "Aceptar plan" sits after the text, so it is read before accepting.
export function PlanDoc({ taskId, thread, showStatus = true, reader = false, onAccepted }: { taskId: string; thread?: ThreadView; showStatus?: boolean; reader?: boolean; onAccepted?: () => void }) {
  const [launch, setLaunch] = useState(false);
  const qc = useQueryClient();
  const plan = usePlan(taskId);
  const p = plan.data;
  const [following, setFollow] = useFollowing();
  const stored = (n: Plan) => ({ revision: n.revision, author: n.author, body: n.body_md });
  const doc = useDocEditor(p && stored(p), following && !reader, {
    delay: 700,
    save: async (body, revision) => {
      const next = await api.savePlan(taskId, { body_md: body, revision });
      qc.setQueryData(qk.planDoc(taskId), next);
      qc.invalidateQueries({ queryKey: qk.card(taskId) });
      return stored(next);
    },
    fetch: async () => stored(await qc.fetchQuery({ queryKey: qk.planDoc(taskId), queryFn: () => api.plan(taskId), staleTime: 0 })),
  });
  const accept = useAcceptPlan(taskId, {
    onSuccess: ({ plan }) => { qc.setQueryData(qk.planDoc(taskId), plan); onAccepted?.(); qc.invalidateQueries({ queryKey: qk.plans(taskId) }); qc.invalidateQueries({ queryKey: qk.card(taskId) }); qc.invalidateQueries({ queryKey: qk.board() }); }
  });

  if (plan.error) return <div className="p-4"><ErrorText error={plan.error} /></div>;
  if (!p) return null;
  return (
    <div className="flex min-h-full flex-col">
      {!reader && <div className="sticky top-0 z-10 flex items-center gap-2 border-b border-slate-200 bg-slate-50/90 px-4 py-2 text-xs text-slate-500 backdrop-blur dark:border-border dark:bg-canvas/90 dark:text-muted">
        {showStatus && <span>{p.revision > 0 ? `Revisión ${p.revision} · ${p.author === "agent" ? "agente" : "tú"}` : "Sin plan"}</span>}
        <FollowButton following={following} onChange={setFollow} />
        {showStatus && p.accepted_at && <span className="flex items-center gap-1 text-emerald-600 dark:text-emerald-400"><Icon icon={Check} aria-hidden="true" className="size-3.5 shrink-0" />Aceptado</span>}
        <span className="flex-1" />
        <span aria-live="polite">{syncLabel(doc.state)}</span>
        {thread && p.accepted_at && <Button className="text-xs" disabled={doc.state !== "saved"} onClick={() => setLaunch(true)}>Implementar</Button>}
        {thread && launch && p.accepted_at && <ImplementPlan thread={thread} taskId={taskId} onClose={() => setLaunch(false)} />}
        {!doc.empty && !p.accepted_at && <Button className="text-xs" onClick={() => accept.mutate()} disabled={accept.isPending || doc.state !== "saved"}>Aceptar plan</Button>}
      </div>}
      {doc.notice && (
        <p className="m-3 mb-0 flex flex-wrap items-center gap-2 rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:bg-amber-950/40 dark:text-amber-300">
          {doc.notice}
          <button type="button" className="underline" onClick={doc.dismiss}>Entendido</button>
        </p>
      )}
      <div className="relative flex-1">
        {doc.empty && <p className="pointer-events-none absolute left-5 top-4 text-sm text-slate-400 dark:text-muted">Escribe el plan o pide al agente que lo escriba. Usa «# » para títulos, «- » para listas y «[] » para casillas.</p>}
        <EditorContent editor={doc.editor} data-doc-editor data-panel-focus className={`${prose} plan-editor px-5 py-4`} />
      </div>
      {reader && (
        <div className="flex items-center gap-3 border-t border-slate-200 px-5 py-3 text-xs text-slate-500 dark:border-border dark:text-muted">
          <span aria-live="polite">{syncLabel(doc.state)}</span>
          {!doc.empty && !p.accepted_at && <Button className="ml-auto" onClick={() => accept.mutate()} disabled={accept.isPending || doc.state !== "saved"}><Icon icon={Check} className="size-4" />Aceptar plan</Button>}
        </div>
      )}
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
          <span className="flex items-center justify-center gap-1.5 rounded-md px-3 py-1.5 text-sm text-slate-500 peer-checked:bg-white peer-checked:font-medium peer-checked:text-slate-900 peer-focus-visible:outline-2 dark:text-muted dark:peer-checked:bg-raised dark:peer-checked:text-white">
            <Icon icon={Check} aria-hidden="true" className={selected ? "size-4" : "invisible size-4"} />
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
