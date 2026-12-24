import { useState, type ReactNode } from "react";
import { Warning } from "@phosphor-icons/react";
import { Icon } from "../../components/icon";
import { useMaintenance, useMaintenanceAction, useTrash, useTrashAction, type MaintenanceAction } from "../../api/queries/maintenance";
import type { MaintenanceReport, TrashItem } from "../../api/types.gen";
import { askConfirm } from "../../components/confirm";
import { Button, ErrorText, Input } from "../../components/ui";
import { useNodes } from "../composer/launch-picker";
import { ALL_NODES, type SectionProps } from "./settings-node";

const KINDS: Record<string, string> = { project: "Proyectos", task: "Tareas", plan: "Planes", memory: "Memorias", skill: "Skills", notice: "Avisos", artifact: "Artefactos" };
const LOW_DISK = 5 * 1024 ** 3;
const STALE_PEER = 60 * 60 * 1000;

function size(bytes: number): string {
  const units = ["B", "KB", "MB", "GB", "TB"];
  let i = 0;
  while (bytes >= 1024 && i < units.length - 1) { bytes /= 1024; i++; }
  return `${bytes.toLocaleString("es", { maximumFractionDigits: i ? 1 : 0 })} ${units[i]}`;
}

const muted = "text-slate-500 dark:text-muted";
const Row = ({ label, value, children }: { label: ReactNode; value?: string; children?: ReactNode }) => (
  <div className="flex flex-wrap items-center gap-2 py-1.5 text-sm">
    <div className="min-w-0 flex-1 break-words">{label}</div>
    {value && <span className="tabular-nums">{value}</span>}
    {children}
  </div>
);
const Alert = ({ children }: { children: ReactNode }) => (
  <p role="status" className="flex items-start gap-2 rounded-md border border-amber-300 bg-amber-50 p-2 text-sm text-amber-900 dark:border-amber-500/40 dark:bg-amber-500/10 dark:text-amber-200">
    <Icon icon={Warning} className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
    <span>{children}</span>
  </p>
);

// MaintenanceSettings is the "Mantenimiento" section: the trash of the mesh and
// the space Dory takes on the selected node(s).
export function MaintenanceSettings({ node }: SectionProps) {
  const nodes = useNodes();
  const shown = node === ALL_NODES ? nodes : nodes.filter((n) => n.value === node);
  return (
    <div className="space-y-8">
      <TrashSettings />
      {shown.map((n) => <NodeMaintenance key={n.value} node={n.value} name={n.label} />)}
    </div>
  );
}

function TrashSettings() {
  const trash = useTrash();
  const act = useTrashAction();
  const [days, setDays] = useState<string | null>(null);
  const items = trash.data?.items ?? [];
  const kinds = Object.entries(KINDS).map(([entity, label]) => ({ entity, label, items: items.filter((i) => i.entity === entity) })).filter((k) => k.items.length);
  const total = (list: TrashItem[]) => size(list.reduce((n, i) => n + i.bytes, 0));
  const purge = (message: string, action: Parameters<typeof act.mutate>[0], withThreads: boolean) =>
    askConfirm(`${message}${withThreads ? " Las tareas se eliminan con todos sus hilos, archivados o no, y sus imágenes, vídeos y worktrees sin cambios pendientes." : ""} Se borrará de todos los nodos y no se puede deshacer.`, "Eliminar").then((ok) => ok && act.mutate(action));
  const saveDays = () => {
    const n = Number(days);
    if (days !== null && Number.isInteger(n) && n !== trash.data?.retention_days) act.mutate({ days: n });
    setDays(null);
  };
  return (
    <section aria-labelledby="trash-title" className="space-y-3">
      <h2 id="trash-title" className="text-lg font-semibold">Papelera</h2>
      <p className={`text-sm ${muted}`}>Lo archivado se puede restaurar. Es común a toda la malla. Al eliminar una tarea para siempre se eliminan también sus hilos.</p>
      <label className="flex items-center gap-2 text-sm">
        Días en la papelera antes de eliminar
        <span className="w-24"><Input type="number" min={1} max={3650} value={days ?? trash.data?.retention_days ?? ""} onChange={(e) => setDays(e.target.value)} onBlur={saveDays} /></span>
      </label>
      <Row label={`${items.length} elementos`} value={total(items)}>
        <Button variant="danger" disabled={!items.length || act.isPending} onClick={() => purge(`¿Vaciar la papelera (${items.length} elementos)?`, { empty: true }, items.some((i) => i.entity === "task"))}>Vaciar papelera</Button>
      </Row>
      {kinds.map((k) => (
        <details key={k.entity}>
          <summary className="cursor-pointer py-1 text-sm">{k.label}: {k.items.length} · {total(k.items)}</summary>
          <div className="max-h-72 overflow-auto pl-4">
            {k.items.map((i) => (
              <Row key={i.id} label={<>{i.title || i.id} <span className={muted}>· {new Date(i.archived_at).toLocaleDateString("es")}</span></>} value={size(i.bytes)}>
                <Button disabled={act.isPending} onClick={() => act.mutate({ restore: { entity: i.entity, id: i.id } })}>Restaurar</Button>
                <Button variant="danger" disabled={act.isPending} onClick={() => purge(`¿Eliminar «${i.title || i.id}»?`, { purge: [{ entity: i.entity, id: i.id }] }, i.entity === "task")}>Eliminar</Button>
              </Row>
            ))}
          </div>
        </details>
      ))}
      <ErrorText error={trash.error ?? act.error} />
    </section>
  );
}

function warnings(r: MaintenanceReport): string[] {
  const out: string[] = [];
  if (r.disk_total_bytes && (r.disk_free_bytes < LOW_DISK || r.disk_free_bytes < r.disk_total_bytes / 20))
    out.push(`Queda poco espacio en disco: ${size(r.disk_free_bytes)} libres.`);
  for (const p of r.log.peers) {
    if (p.outdated) out.push(`${p.name || p.node} no admite la eliminación definitiva: actualízalo. Hasta entonces no se aplica el borrado automático.`);
    if (p.pending > 0 && (!p.synced_at || Date.now() - Date.parse(p.synced_at) > STALE_PEER))
      out.push(`${p.name || p.node} está desconectado e impide compactar ${p.pending} operaciones.`);
  }
  const waiting = r.log.purges.filter((p) => p.waiting.length);
  if (waiting.length) out.push(`${waiting.length} marcas de eliminación pendientes de confirmar por ${[...new Set(waiting.flatMap((p) => p.waiting))].join(", ")}.`);
  return out;
}

function NodeMaintenance({ node, name }: { node: string; name: string }) {
  const report = useMaintenance(node);
  const act = useMaintenanceAction(node);
  const r = report.data;
  const button = (action: MaintenanceAction, label: string, confirm?: string, disabled = false) => (
    <Button disabled={disabled || act.isPending}
      onClick={() => (confirm ? askConfirm(confirm, label) : Promise.resolve(true)).then((ok) => ok && act.mutate(action))}>
      {act.isPending && act.variables === action ? "Limpiando…" : label}
    </Button>
  );
  const removable = r?.worktrees.filter((w) => w.removable) ?? [];
  return (
    <section aria-label={`Espacio en ${name}`} className="space-y-2">
      <h2 className="text-lg font-semibold">{name}</h2>
      {report.isLoading && <p className={`text-sm ${muted}`}>Midiendo el espacio…</p>}
      <ErrorText error={report.error ?? act.error} />
      {r && (
        <>
          {warnings(r).map((w) => <Alert key={w}>{w}</Alert>)}
          {r.disk_total_bytes > 0 && <Row label="Disco libre" value={`${size(r.disk_free_bytes)} de ${size(r.disk_total_bytes)}`} />}
          <Row label="Base de datos (dory.db)" value={size(r.database_bytes)}>{button("compact", "Compactar y VACUUM")}</Row>
          <div className={`pl-4 ${muted}`}>
            <Row label={`Registro pendiente de compactar: ${r.log.ops} operaciones`} value={size(r.log.ops_bytes)} />
            <Row label={`Instantáneas: ${r.log.snapshots} filas`} value={size(r.log.snapshot_bytes)} />
          </div>
          <Row label={<>Adjuntos de hilos <span className={muted}>({size(r.archived_attachments_bytes)} de hilos archivados)</span></>} value={size(r.attachments_bytes)}>
            {button("attachments", "Borrar los archivados", "¿Borrar los adjuntos de los hilos archivados? No se pueden recuperar.", !r.archived_attachments_bytes)}
          </Row>
          <Row label="Modelos de dictado" value={size(r.models_bytes)} />
          <Row label={<>Artefactos <span className={muted}>(historial local, PDFs y vistas previas de pizarras)</span></>} value={size(r.artifacts_bytes)} />
          <Row label={`Worktrees: ${r.worktrees.length} (${removable.length} se pueden limpiar)`} value={size(r.worktrees.reduce((n, w) => n + w.bytes, 0))}>
            {button("worktrees", "Limpiar worktrees", `¿Eliminar ${removable.length} worktrees limpios de ramas fusionadas o tareas cerradas?`, !removable.length)}
          </Row>
          <div className="pl-4">
            {r.worktrees.map((w) => (
              <Row key={w.path} value={size(w.bytes)} label={
                <>
                  <span className="font-mono text-xs">{w.branch || "sin rama"}</span>
                  <span className={muted}> · {w.merged ? "fusionada" : w.closed ? "tarea cerrada" : "sin fusionar"}{w.dirty ? " · con cambios" : ""}{w.removable ? " · se puede limpiar" : ""}</span>
                  <span className={`block text-xs ${muted}`}>{w.path}</span>
                </>
              } />
            ))}
          </div>
        </>
      )}
    </section>
  );
}
