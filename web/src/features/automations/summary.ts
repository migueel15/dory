// Readable Spanish labels and the one-sentence summary of a rule.
import type { Action, AutomationInput, Schedule, Trigger } from "../../api/automations";

export const EVENT_GROUPS: { title: string; events: [string, string][] }[] = [
  { title: "CI", events: [["ci.finished", "Termina la CI"], ["workflow.finished", "Termina un workflow"], ["job.finished", "Termina un job"], ["check.finished", "Termina un check"], ["status.changed", "Cambia un estado de commit"]] },
  { title: "Pull requests", events: [["pull.opened", "Se abre"], ["pull.updated", "Commits nuevos"], ["pull.ready", "Lista para revisar"], ["pull.merged", "Se fusiona"], ["pull.closed", "Se cierra"], ["pull.labeled", "Se etiqueta"], ["review.submitted", "Llega una revisión"], ["comment.created", "Llega un comentario"]] },
  { title: "Issues y ramas", events: [["issue.opened", "Issue abierta"], ["issue.closed", "Issue cerrada"], ["issue.reopened", "Issue reabierta"], ["issue.labeled", "Issue etiquetada"], ["push", "Push"]] },
];
const EVENT_LABELS = Object.fromEntries(EVENT_GROUPS.flatMap((g) => g.events));

const CI_TYPES = ["ci.finished", "workflow.finished", "job.finished", "check.finished", "status.changed"];
export const hasCI = (t: Trigger) => t.source === "github" && !!t.types?.some((x) => CI_TYPES.includes(x));

export const RESULT_LABELS: Record<string, string> = {
  success: "Bien", failure: "Falla", cancelled: "Cancelada",
  approved: "Aprobada", changes_requested: "Pide cambios", commented: "Comentada",
};
export const OPERATORS = [
  { value: "eq", label: "es igual a" }, { value: "neq", label: "es distinto de" }, { value: "contains", label: "contiene" },
  { value: "exists", label: "existe" }, { value: "gt", label: "es mayor que" }, { value: "lt", label: "es menor que" },
];
export const WEEKDAYS = ["dom", "lun", "mar", "mié", "jue", "vie", "sáb"];

export const when = (iso?: string) => (iso ? new Date(iso).toLocaleString("es-ES", { dateStyle: "short", timeStyle: "short" }) : "");

export type Names = { thread?: (id: string) => string | undefined; project?: (id: string) => string | undefined; webhook?: (id: string) => string | undefined };

export function scheduleText(s: Schedule): string {
  if (s.at) return `Una vez el ${when(s.at)}`;
  if (s.every_minutes) {
    if (s.every_minutes % 60 === 0) {
      const h = s.every_minutes / 60;
      return h === 1 ? "Cada hora" : `Cada ${h} horas`;
    }
    return `Cada ${s.every_minutes} min`;
  }
  if (s.daily) {
    const iv = s.interval && s.interval > 1 ? s.interval : 1;
    if (s.month_day) {
      return `${iv === 1 ? "Cada mes" : `Cada ${iv} meses`}, el día ${s.month_day} a las ${s.daily}`;
    }
    if (s.weekdays?.length) {
      const days = s.weekdays.map((d) => WEEKDAYS[d]).join(", ");
      return `${iv === 1 ? "Cada semana" : `Cada ${iv} semanas`} (${days}) a las ${s.daily}`;
    }
    return `${iv === 1 ? "Cada día" : `Cada ${iv} días`} a las ${s.daily}`;
  }
  return "Según un horario";
}

function whenText(input: AutomationInput, names: Names) {
  const t = input.trigger;
  if (t.source === "schedule") return scheduleText(t.schedule ?? {});
  if (t.source === "webhook") {
    const n = t.filters?.length ?? 0;
    const name = t.webhook_id && names.webhook?.(t.webhook_id);
    return `Cuando llegue ${name ? `el webhook «${name}»` : "un webhook"}${n ? ` que cumpla ${n} filtro${n > 1 ? "s" : ""}` : ""}`;
  }
  const types = t.types ?? [];
  let what = types.map((x) => (EVENT_LABELS[x] ?? x).toLowerCase()).join(" o ") || "haya actividad";
  if (types.length === 1 && types[0] === "ci.finished") {
    const sets = [t.results ?? [], ...input.actions.map((a) => a.results ?? [])].filter((r) => r.length);
    const only = (r: string) => (t.results?.length || input.actions.every((a) => a.results?.length)) && sets.every((s) => s.length === 1 && s[0] === r);
    what = only("failure") ? "falle la CI" : only("success") ? "la CI termine bien" : "termine la CI";
  } else if (types.length) {
    what = `ocurra: ${what}`;
  }
  const repo = t.repo?.split("/").pop();
  const where = t.number ? ` de la PR ${t.number}${repo ? ` de ${repo}` : ""}`
    : t.branch ? ` de la rama ${t.branch}${repo ? ` de ${repo}` : ""}`
    : repo ? ` en ${repo}` : "";
  return `Cuando ${what}${where}`;
}

function actionText(a: Action, input: AutomationInput, names: Names) {
  const prefix = a.results?.length === 1 && a.results[0] === "failure" ? "si falla, "
    : a.results?.length === 1 && a.results[0] === "success" ? "si termina bien, " : "";
  if (a.deleted) return `${prefix}omitir el hilo eliminado`;
  if (a.kind === "notify") return `${prefix}avisarte`;
  if (a.kind === "new_thread") {
    const project = a.new_thread?.project_id && names.project?.(a.new_thread.project_id);
    return `${prefix}crear un hilo${project ? ` en ${project}` : ""}`;
  }
  if (input.thread_id && a.thread_id === input.thread_id) return `${prefix}continuar este hilo`;
  const title = a.thread_id && names.thread?.(a.thread_id);
  return `${prefix}continuar ${title ? `«${title}»` : "un hilo"}`;
}

export const summary = (input: AutomationInput, names: Names = {}) =>
  `${whenText(input, names)} → ${input.actions.map((a) => actionText(a, input, names)).join("; ") || "sin acciones"}`;
