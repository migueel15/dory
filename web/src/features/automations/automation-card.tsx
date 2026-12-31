// One rule with its state, actions and run history.
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { automationsApi, type Automation, type AutomationRun } from "../../api/automations";
import { useAutomationAction, useAutomationRuns } from "../../api/queries/automations";
import { askConfirm } from "../../components/confirm";
import { Button, Card, ErrorText, Notice, StatusPill, type Tone } from "../../components/ui";
import { muted } from "./fields";
import { summary, when, type Names } from "./summary";

const STATUS: Record<Automation["status"], { label: string; tone: Tone }> = {
  active: { label: "Activa", tone: "green" },
  paused: { label: "En pausa", tone: "slate" },
  finished: { label: "Finalizada", tone: "violet" },
};
const RUN: Record<AutomationRun["status"], { label: string; tone: Tone }> = {
  queued: { label: "En cola", tone: "sky" },
  grouping: { label: "Agrupando", tone: "sky" },
  waiting: { label: "Esperando", tone: "amber" },
  done: { label: "Hecha", tone: "green" },
  failed: { label: "Fallida", tone: "red" },
  cancelled: { label: "Cancelada", tone: "slate" },
  expired: { label: "Caducada", tone: "slate" },
};

const ThreadLink = ({ id, children }: { id: string; children: string }) => (
  <Link to="/threads/$threadId" params={{ threadId: id }} className="text-accent underline-offset-2 hover:underline dark:text-accent-text">{children}</Link>
);

export function AutomationCard({ a, names, onEdit, bare }: { a: Automation; names: Names; onEdit: () => void; bare?: boolean }) {
  const [history, setHistory] = useState(false);
  const toggle = useAutomationAction(() => (a.status === "active" ? automationsApi.pause(a.id) : automationsApi.resume(a.id)));
  const test = useAutomationAction(() => automationsApi.test(a.id));
  const remove = useAutomationAction(() => automationsApi.remove(a.id));
  const askRemove = async () => {
    if (await askConfirm(`¿Eliminar «${a.name}»? Lo que esté en espera se cancela.`, "Eliminar")) remove.mutate();
  };
  const origin = a.created_in || a.thread_id;
  const status = STATUS[a.status] ?? STATUS.paused;
  const details = [
    `Nodo: ${a.node_name || a.node_id.slice(0, 8)}${a.node_online ? "" : " (apagado)"}`,
    a.last_run_at ? `Última ejecución: ${when(a.last_run_at)}` : "Sin ejecuciones",
    a.next_at && `Próxima: ${when(a.next_at)}`,
    a.delivery === "poll" && "Por sondeo",
  ].filter(Boolean);
  const text = summary(a, names);
  const content = (
    <>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <h3 className="min-w-0 break-words text-sm font-medium text-slate-900 dark:text-text">{a.name}</h3>
          <StatusPill tone={status.tone}>{status.label}</StatusPill>
          {a.thread_id && <StatusPill>Suscripción</StatusPill>}
        </div>
        <div className="flex flex-wrap gap-1.5">
          {(a.status !== "finished" || (a.thread_id && a.status_reason === "El hilo se archivó")) && <Button variant="ghost" className="sm:h-8" disabled={toggle.isPending} onClick={() => toggle.mutate()}>{a.status === "active" ? "Pausar" : "Reanudar"}</Button>}
          <Button variant="ghost" className="sm:h-8" onClick={onEdit}>Editar</Button>
          <Button variant="ghost" className="sm:h-8" disabled={test.isPending} onClick={() => test.mutate()}>{test.isPending ? "Probando…" : "Probar"}</Button>
          <Button variant="ghost" className="sm:h-8" aria-expanded={history} onClick={() => setHistory(!history)}>Historial</Button>
          <Button variant="danger" className="sm:h-8" disabled={remove.isPending} onClick={() => void askRemove()}>Eliminar</Button>
        </div>
      </div>
      {text !== a.name && <p className="break-words text-sm text-slate-700 dark:text-text-secondary">{text}</p>}
      <p className={muted}>
        Creada por {a.created_by === "agent" ? "un agente" : "ti"}
        {origin && <> · <ThreadLink id={origin}>{(origin === a.thread_id && a.thread_title) || names.thread?.(origin) || "ver hilo"}</ThreadLink></>}
        {" · "}{details.join(" · ")}
      </p>
      {a.status_reason && <p className={muted}>{a.status_reason}</p>}
      {(a.problem || a.delivery === "unavailable") && <p role="alert" className="break-words text-xs text-amber-700 dark:text-amber-400">{a.problem || "Ahora mismo no puede recibir eventos."}</p>}
      {test.isSuccess && <p role="status" className="text-xs text-slate-600 dark:text-muted">Prueba lanzada. Mira el historial.</p>}
      <ErrorText error={toggle.error ?? test.error ?? remove.error} />
      {history && <Runs id={a.id} />}
    </>
  );
  return bare ? <div className="space-y-2 px-4 py-3">{content}</div> : <Card className="space-y-2">{content}</Card>;
}

function Runs({ id }: { id: string }) {
  const runs = useAutomationRuns(id);
  const cancel = useAutomationAction((run: string) => automationsApi.cancelRun(id, run));
  if (runs.isLoading) return <Notice loading />;
  return (
    <div className="space-y-1 border-t border-slate-200 pt-2 dark:border-border">
      <ErrorText error={runs.error ?? cancel.error} />
      {runs.data?.length === 0 && <p className={muted}>Aún no hay ejecuciones.</p>}
      <ul className="space-y-2">
        {runs.data?.map((r) => (
          <li key={r.id} className="flex flex-wrap items-center gap-2 text-sm">
            <StatusPill tone={RUN[r.status]?.tone}>{RUN[r.status]?.label ?? r.status}</StatusPill>
            <span className={muted}>{when(r.created_at)}</span>
            {r.thread_id && <ThreadLink id={r.thread_id}>Ver hilo</ThreadLink>}
            {["queued", "grouping", "waiting"].includes(r.status) && <Button variant="ghost" disabled={cancel.isPending} onClick={() => cancel.mutate(r.id)}>Cancelar</Button>}
            {r.reason && <span className={`w-full break-words ${muted}`}>{r.reason}</span>}
          </li>
        ))}
      </ul>
    </div>
  );
}
