import { CircleNotch, GitMerge, GitPullRequest } from "@phosphor-icons/react";
import { Icon } from "../../components/icon";
import { type BoardCard } from "../../api/client";

// Fixed meaning of each state color (requirement RF-48).
export const TONE = {
  working: "text-blue-500", planning: "text-accent", attention: "text-warning-text", ci: "text-warning-text", review: "text-warning-text",
  ready: "text-success-text", merged: "text-merged-text", failed: "text-danger-text", idle: "text-slate-400 dark:text-muted",
};

// GithubMark is GitHub's round mark.
function GithubMark() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true" className="size-3.5 fill-slate-800 dark:fill-text">
      <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82a7.42 7.42 0 0 1 4 0c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8Z" />
    </svg>
  );
}

// origin is the small round icon of the provider a task comes from; Dory's own tasks keep a grey dot.
function origin(c: BoardCard): { icon: React.ReactNode; label: string } {
  if (c.source === "github") return { icon: <GithubMark />, label: "Tarea de GitHub" };
  return { icon: <span className="size-2.5 rounded-full bg-slate-300 dark:bg-slate-600" />, label: "Inactivo" };
}

// slot is the single icon of a card (requirement RF-47), with its meaning for the tooltip: its state, or its origin when there is none to show.
export function slot(c: BoardCard): { icon: React.ReactNode; label: string } {
  if (c.threads.some((t) => t.status === "working")) {
    const planning = c.reason === "planning" || c.threads.filter((t) => t.status === "working").every((t) => t.kind === "plan");
    return planning
      ? { icon: <Icon icon={CircleNotch} className={`size-4 animate-spin ${TONE.planning}`} />, label: "Planificando" }
      : { icon: <Icon icon={CircleNotch} className={`size-4 animate-spin ${TONE.working}`} />, label: "Un agente está trabajando" };
  }
  const pull = c.pull;
  if (c.pr_state === "merged") return { icon: <Icon icon={GitMerge} className={`size-4 ${TONE.merged}`} weight="fill" />, label: "PR fusionada" };
  if (c.pr_state === "closed") return { icon: <Icon icon={GitPullRequest} className={`size-4 ${TONE.idle}`} />, label: "PR cerrada sin fusionar" };
  if (pull) {
    if (pull.ci === "FAILURE" || pull.ci === "ERROR") return { icon: <Icon icon={GitPullRequest} className={`size-4 ${TONE.failed}`} weight="fill" />, label: "CI fallido" };
    if (pull.ci === "PENDING" || pull.ci === "EXPECTED") return { icon: <Icon icon={GitPullRequest} className={`size-4 ${TONE.ci}`} weight="fill" />, label: "CI en ejecución" };
    if (pull.mergeable === "CONFLICTING") return { icon: <Icon icon={GitPullRequest} className={`size-4 ${TONE.failed}`} weight="fill" />, label: "Conflictos de merge" };
    if (pull.review_decision === "CHANGES_REQUESTED" || pull.review_requests.length > 0) return { icon: <Icon icon={GitPullRequest} className={`size-4 ${TONE.review}`} weight="fill" />, label: pull.review_decision === "CHANGES_REQUESTED" ? "Cambios pedidos" : "Review pendiente" };
    if (pull.draft) return { icon: <Icon icon={GitPullRequest} className="size-4 text-slate-500 dark:text-muted" />, label: "PR en draft" };
    return { icon: <Icon icon={GitPullRequest} className={`size-4 ${TONE.ready}`} weight="fill" />, label: "Lista para mergear" };
  }
  if (c.threads.some((t) => t.status === "waiting" || (t.pending_questions ?? 0) > 0)) return { icon: <span className="size-2.5 rounded-full bg-warning" />, label: "Necesita tu respuesta" };
  if (c.threads.some((t) => t.status === "error")) return { icon: <span className="size-2.5 rounded-full bg-danger" />, label: "El hilo falló" };
  return origin(c);
}

