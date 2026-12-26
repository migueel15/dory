import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { type BoardCard } from "../../api/client";
import { qk } from "../../api/queries/keys";
import { useArchiveTask,useTaskStage } from "../../api/queries/tasks";
import { askConfirm } from "../../components/confirm";
import { ContextMenu,type ContextAction } from "../../components/context-menu";

export type QuickLaunch = "define" | "implement";

// TaskQuickMenu is the right-click menu of a kanban card: the useful actions
// for the card's column, without opening the detail.
export function TaskQuickMenu({ c, x, y, onClose, onOpen, onError }: { c: BoardCard; x: number; y: number; onClose: () => void; onOpen: (launch?: QuickLaunch) => void; onError: (e: unknown) => void }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const refresh = () => { qc.invalidateQueries({ queryKey: qk.board() }); qc.invalidateQueries({ queryKey: qk.card(c.id) }); };
  const stage = useTaskStage(c.id, { onSuccess: refresh, onError: onError });
  const archive = useArchiveTask(c.id, { onSuccess: refresh, onError: onError });
  const latest = c.threads.length ? c.threads.reduce((a, b) => ((b.last_activity_at ?? b.updated_at) >= (a.last_activity_at ?? a.updated_at) ? b : a)) : undefined;
  const pullUrl = c.pull?.url ?? (c.repo && c.pr_number && /^[\w.-]+\/[\w.-]+$/.test(c.repo) ? `https://github.com/${c.repo}/pull/${c.pr_number}` : undefined);
  const a: ContextAction[] = [{ label: "Abrir", run: () => onOpen() }];
  const lastThread = () => latest && a.push({ label: "Ir al último hilo", run: () => navigate({ to: "/threads/$threadId", params: { threadId: latest.id } }) });
  const viewPull = () => pullUrl && a.push({ label: "Ver PR en GitHub", run: () => window.open(pullUrl, "_blank", "noreferrer") });
  const hasActivePull = (c.pulls ?? []).some((p) => p.state !== "merged" && p.state !== "closed") || (!!c.pr_number && c.pr_state !== "merged" && c.pr_state !== "closed");
  const markDone = () => !hasActivePull && a.push({ label: "Marcar como hecha", run: () => stage.mutate("done") });
  switch (c.column) {
    case "inbox":
      a.push({ label: "Definir plan", run: () => onOpen("define") },
        { label: "Implementar directamente", disabled: c.blockers.length > 0, run: () => onOpen("implement") },
        { label: "Marcar como lista", run: () => stage.mutate("ready") });
      markDone();
      a.push({ label: "Cancelar tarea", run: () => stage.mutate("cancelled") });
      break;
    case "ready":
      a.push({ label: c.has_plan ? "Revisar plan" : "Definir plan", run: () => onOpen("define") },
        { label: "Implementar", disabled: c.blockers.length > 0, run: () => onOpen("implement") },
        { label: "Volver a Entrada", run: () => stage.mutate("inbox") });
      markDone();
      a.push({ label: "Cancelar tarea", run: () => stage.mutate("cancelled") });
      break;
    case "working": case "needs_you":
      lastThread();
      viewPull();
      a.push({ label: "Abrir otro hilo", run: () => onOpen("implement") });
      markDone();
      break;
    case "in_review": case "ready_to_merge":
      viewPull(); lastThread();
      break;
    case "done":
      viewPull();
      if (c.stage === "done" && !c.pr_number) a.push({ label: "Reabrir", run: () => stage.mutate("ready") });
      break;
    case "cancelled":
      a.push({ label: "Reabrir", run: () => stage.mutate("ready") });
      break;
  }
  a.push({ label: "Copiar ID", separated: true, run: () => { navigator.clipboard.writeText(c.id).catch(onError); } },
    { label: "Archivar", danger: true, run: () => { askConfirm("¿Archivar la tarea?", "Archivar").then((ok) => ok && archive.mutate()); } });
  return <ContextMenu x={x} y={y} actions={a} onClose={onClose} label={`Acciones de ${c.title}`} />;
}
