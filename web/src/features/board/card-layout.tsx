import { COLUMN_LABELS, type BoardCard } from "../../api/client";
import { slot } from "./card-status";

// Cards take the height their content needs; the column measures them to know how many fit.
export const MORE_H = 32;
export const GAP = 8;
export const PAD = 8;

// ago is the short relative time of the last activity.
export function ago(iso?: string | null): string {
  const t = iso ? Date.parse(iso) : NaN;
  if (Number.isNaN(t)) return "";
  const m = Math.floor((Date.now() - t) / 60_000);
  if (m < 1) return "ahora";
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h} h`;
  return `${Math.floor(h / 24)} d`;
}

// archivedThreadsCount reads the count from light board cards, falling back to full arrays from older nodes or cache.
export const archivedThreadsCount = (c: { archived_threads_count?: number; archived_threads?: unknown[] }) =>
  c.archived_threads_count ?? c.archived_threads?.length ?? 0;

export const lastActivity = (c: BoardCard) => c.threads.reduce((a, t) => { const x = t.last_activity_at ?? t.updated_at; return x > a ? x : a; }, c.updated_at);

// status is the colored text at the foot of a card. busy marks work in progress on GitHub (checks running).
export function status(c: BoardCard): { text: string; cls: string; busy?: boolean } {
  if (c.blockers.length > 0) return { text: "Bloqueada", cls: "text-red-600 dark:text-red-400" };
  if (c.threads.some((t) => t.status === "working")) {
    const planning = c.reason === "planning" || c.threads.filter((t) => t.status === "working").every((t) => t.kind === "plan");
    return planning
      ? { text: "Planificando", cls: "text-indigo-600 dark:text-indigo-400" }
      : { text: "Trabajando", cls: "text-blue-600 dark:text-blue-400" };
  }
  if (c.threads.some((t) => t.status === "waiting" || (t.pending_questions ?? 0) > 0)) return { text: "Te necesita", cls: "text-orange-600 dark:text-orange-400" };
  if (c.threads.some((t) => t.status === "error")) return { text: "Hilo fallido", cls: "text-red-600 dark:text-red-400" };
  if (c.column === "needs_you" && c.reason === "ready_to_validate") return { text: "Lista para validar", cls: "text-indigo-600 dark:text-indigo-400" };
  if (c.column === "needs_you" && c.reason === "plan_pending") return { text: "Plan pendiente", cls: "text-indigo-600 dark:text-indigo-400" };
  if (c.column === "needs_you" && c.reason === "implemented_no_pr") return { text: "Sin PR · Validar", cls: "text-amber-600 dark:text-amber-400" };
  if (c.column === "needs_you" && c.reason === "pr_closed_unmerged") return { text: "PR cerrada", cls: "text-red-600 dark:text-red-400" };
  const p = c.pull;
  if (p && c.pr_state !== "merged" && c.pr_state !== "closed") {
    const passed = p.ci_passed ?? 0, failed = p.ci_failed ?? 0, running = p.ci_pending ?? 0;
    const total = passed + failed + running;
    if (failed > 0 || p.ci === "FAILURE" || p.ci === "ERROR") return { text: failed > 0 ? `CI: ${failed} ${failed === 1 ? "falla" : "fallan"}` : "CI fallido", cls: "text-red-600 dark:text-red-400" };
    if (p.mergeable === "CONFLICTING") return { text: "Conflictos", cls: "text-red-600 dark:text-red-400" };
    if (running > 0 || p.ci === "PENDING" || p.ci === "EXPECTED") return { text: total > 0 ? `CI ${passed}/${total}` : "CI en curso", cls: "text-amber-600 dark:text-amber-400", busy: true };
    const approved = p.approved_by?.length ?? 0, waiting = p.review_requests.length;
    if (p.review_decision === "CHANGES_REQUESTED" || (p.changes_by?.length ?? 0) > 0) return { text: "Cambios pedidos", cls: "text-red-600 dark:text-red-400" };
    if (p.draft) return { text: "Borrador", cls: "text-slate-500 dark:text-muted" };
    if (waiting > 0) return { text: approved > 0 ? `${approved}/${approved + waiting} aprobadas` : "Review pendiente", cls: "text-amber-600 dark:text-amber-400" };
    if (c.column === "ready_to_merge") return { text: approved > 1 ? `${approved}/${approved} aprobadas` : "Lista para merge", cls: "text-emerald-600 dark:text-emerald-400" };
    return { text: slot(c).label, cls: "text-amber-600 dark:text-amber-400" };
  }
  if (c.pulls?.length) return { text: COLUMN_LABELS[c.column], cls: "text-slate-500 dark:text-muted" };
  if (c.pr_state) return { text: slot(c).label, cls: "text-slate-500 dark:text-muted" };
  if (c.column === "ready") return c.plan_accepted ? { text: "Plan aceptado", cls: "text-emerald-600 dark:text-emerald-400" } : { text: "Lista", cls: "text-slate-500 dark:text-muted" };
  return { text: "Sin empezar", cls: "text-slate-500 dark:text-muted" };
}

