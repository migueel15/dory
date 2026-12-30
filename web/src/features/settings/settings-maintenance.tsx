import { useState } from "react";
import { ArrowCounterClockwise, CaretRight, Trash, Warning } from "@phosphor-icons/react";
import { Icon } from "../../components/icon";
import { useMaintenance, useMaintenanceAction, useTrash, useTrashAction, type MaintenanceAction } from "../../api/queries/maintenance";
import type { MaintenanceReport, TrashItem } from "../../api/types.gen";
import { askConfirm } from "../../components/confirm";
import { Badge, Button, ErrorText, iconButton, Input, Notice, SettingGroup, SettingRow } from "../../components/ui";
import { useNodes } from "../composer/launch-picker";
import { ALL_NODES, type SectionProps } from "./settings-node";

const KINDS: Record<string, string> = {
  project: "Proyectos",
  task: "Tareas",
  plan: "Planes",
  memory: "Memorias",
  skill: "Skills",
  notice: "Avisos",
  artifact: "Artefactos",
};
const LOW_DISK = 5 * 1024 ** 3;
const STALE_PEER = 60 * 60 * 1000;

function size(bytes: number): string {
  const units = ["B", "KB", "MB", "GB", "TB"];
  let i = 0;
  while (bytes >= 1024 && i < units.length - 1) { bytes /= 1024; i++; }
  return `${bytes.toLocaleString("es", { maximumFractionDigits: i ? 1 : 0 })} ${units[i]}`;
}

// MaintenanceSettings is the "Mantenimiento" section: the trash of the mesh and
// the space Dory takes on the selected node(s).
export function MaintenanceSettings({ node }: SectionProps) {
  const nodes = useNodes();
  const shown = node === ALL_NODES ? nodes : nodes.filter((n) => n.value === node);
  return (
    <div className="space-y-6">
      <TrashSettings />
      {shown.map((n) => <NodeMaintenance key={n.value} node={n.value} name={n.label} />)}
    </div>
  );
}

function TrashSettings() {
  const trash = useTrash();
  const act = useTrashAction();
  const [days, setDays] = useState<string | null>(null);
  const [openKinds, setOpenKinds] = useState<Record<string, boolean>>({});
  const items = trash.data?.items ?? [];
  const kinds = Object.entries(KINDS)
    .map(([entity, label]) => ({ entity, label, items: items.filter((i) => i.entity === entity) }))
    .filter((k) => k.items.length);
  const total = (list: TrashItem[]) => size(list.reduce((n, i) => n + i.bytes, 0));

  const purge = (message: string, action: Parameters<typeof act.mutate>[0], withThreads: boolean) =>
    askConfirm(
      `${message}${withThreads ? " Las tareas se eliminan con todos sus hilos, adjuntos y worktrees sin cambios pendientes." : ""} Se borrará de todos los nodos y no se puede deshacer.`,
      "Eliminar",
    ).then((ok) => ok && act.mutate(action));

  const saveDays = () => {
    const n = Number(days);
    if (days !== null && Number.isInteger(n) && n >= 1 && n <= 3650 && n !== trash.data?.retention_days) {
      act.mutate({ days: n });
    }
    setDays(null);
  };

  const toggleKind = (entity: string) => setOpenKinds((cur) => ({ ...cur, [entity]: !cur[entity] }));

  return (
    <div className="space-y-2">
      <SettingGroup
        title="Papelera"
        action={
          <Button
            type="button"
            variant="danger"
            className="sm:h-8"
            disabled={!items.length || act.isPending}
            onClick={() =>
              purge(
                `¿Vaciar la papelera (${items.length} ${items.length === 1 ? "elemento" : "elementos"})?`,
                { empty: true },
                items.some((i) => i.entity === "task"),
              )
            }
          >
            <Icon icon={Trash} className="size-3.5" aria-hidden="true" />
            Vaciar
          </Button>
        }
      >
        <SettingRow
          inline
          title="Retención"
          help="Días antes de eliminar definitivamente. Común a toda la malla."
          htmlFor="trash-retention-days"
        >
          <Input
            id="trash-retention-days"
            type="number"
            min={1}
            max={3650}
            value={days ?? trash.data?.retention_days ?? ""}
            onChange={(e) => setDays(e.target.value)}
            onBlur={saveDays}
            onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }}
            className="w-20 text-right tabular-nums sm:h-8"
          />
        </SettingRow>

        {trash.isLoading ? (
          <div className="px-4 py-3 text-sm text-slate-500 dark:text-muted">Cargando…</div>
        ) : items.length === 0 ? (
          <div className="px-4 py-3 text-sm text-slate-500 dark:text-muted">La papelera está vacía.</div>
        ) : (
          kinds.map((k) => {
            const open = !!openKinds[k.entity];
            return (
              <div key={k.entity}>
                <button
                  type="button"
                  aria-expanded={open}
                  onClick={() => toggleKind(k.entity)}
                  className="flex min-h-11 w-full items-center gap-2 px-4 py-2.5 text-left text-sm hover:bg-slate-50 dark:hover:bg-raised/60 sm:min-h-0"
                >
                  <Icon
                    icon={CaretRight}
                    className={`size-3.5 shrink-0 text-slate-500 transition-transform duration-150 dark:text-muted ${open ? "rotate-90" : ""}`}
                    aria-hidden="true"
                  />
                  <span className="font-medium text-slate-900 dark:text-text">{k.label}</span>
                  <Badge>{k.items.length}</Badge>
                  <span className="ml-auto text-xs tabular-nums text-slate-500 dark:text-muted">{total(k.items)}</span>
                </button>
                {open && (
                  <div className="max-h-72 divide-y divide-slate-200 overflow-auto border-t border-slate-200 bg-slate-50/70 dark:divide-border dark:border-border dark:bg-raised/40">
                    {k.items.map((i) => {
                      const label = i.title || i.id;
                      return (
                        <div key={i.id} className="flex items-center gap-2 px-4 py-2">
                          <div className="min-w-0 flex-1">
                            <div className="truncate text-sm text-slate-900 dark:text-text">{label}</div>
                            <div className="text-xs tabular-nums text-slate-500 dark:text-muted">
                              {new Date(i.archived_at).toLocaleDateString("es")} · {size(i.bytes)}
                            </div>
                          </div>
                          <div className="flex shrink-0 items-center gap-1">
                            <button
                              type="button"
                              title="Restaurar"
                              aria-label={`Restaurar ${label}`}
                              disabled={act.isPending}
                              onClick={() => act.mutate({ restore: { entity: i.entity, id: i.id } })}
                              className={`${iconButton} min-h-11 min-w-11 sm:min-h-0 sm:min-w-8`}
                            >
                              <Icon icon={ArrowCounterClockwise} className="size-4" aria-hidden="true" />
                            </button>
                            <button
                              type="button"
                              title="Eliminar definitivamente"
                              aria-label={`Eliminar ${label}`}
                              disabled={act.isPending}
                              onClick={() =>
                                purge(
                                  `¿Eliminar «${label}»?`,
                                  { purge: [{ entity: i.entity, id: i.id }] },
                                  i.entity === "task",
                                )
                              }
                              className={`${iconButton} min-h-11 min-w-11 enabled:hover:text-danger-text dark:enabled:hover:text-danger-text sm:min-h-0 sm:min-w-8`}
                            >
                              <Icon icon={Trash} className="size-4" aria-hidden="true" />
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })
        )}
      </SettingGroup>
      <ErrorText error={trash.error ?? act.error} />
    </div>
  );
}

function warnings(r: MaintenanceReport): string[] {
  const out: string[] = [];
  if (r.disk_total_bytes && (r.disk_free_bytes < LOW_DISK || r.disk_free_bytes < r.disk_total_bytes / 20)) {
    out.push(`Poco espacio en disco: ${size(r.disk_free_bytes)} libres.`);
  }
  for (const p of r.log.peers) {
    if (p.outdated) {
      out.push(`${p.name || p.node} no admite la eliminación definitiva; actualízalo.`);
    }
    if (p.pending > 0 && (!p.synced_at || Date.now() - Date.parse(p.synced_at) > STALE_PEER)) {
      out.push(`${p.name || p.node} está desconectado e impide compactar ${p.pending} operaciones.`);
    }
  }
  const waiting = r.log.purges.filter((p) => p.waiting.length);
  if (waiting.length) {
    out.push(`${waiting.length} eliminaciones pendientes de confirmar por ${[...new Set(waiting.flatMap((p) => p.waiting))].join(", ")}.`);
  }
  return out;
}

function NodeMaintenance({ node, name }: { node: string; name: string }) {
  const report = useMaintenance(node);
  const act = useMaintenanceAction(node);
  const [showWorktrees, setShowWorktrees] = useState(false);
  const r = report.data;

  const runAction = (action: MaintenanceAction, label: string, confirm?: string, confirmVerb = label, disabled = false) => (
    <Button
      type="button"
      variant="ghost"
      className="sm:h-8"
      disabled={disabled || act.isPending}
      onClick={() => (confirm ? askConfirm(confirm, confirmVerb) : Promise.resolve(true)).then((ok) => ok && act.mutate(action))}
    >
      {act.isPending && act.variables === action ? "Limpiando…" : label}
    </Button>
  );

  if (report.isLoading) {
    return (
      <section aria-label={`Espacio en ${name}`} className="space-y-2">
        <h2 className="text-base font-semibold text-slate-900 dark:text-text">{name}</h2>
        <Notice loading />
      </section>
    );
  }

  const removable = r?.worktrees.filter((w) => w.removable) ?? [];
  const worktreesBytes = r?.worktrees.reduce((n, w) => n + w.bytes, 0) ?? 0;
  const alerts = r ? warnings(r) : [];

  return (
    <div className="space-y-2">
      <SettingGroup
        title={name}
        action={
          r && r.disk_total_bytes > 0 ? (
            <span className="text-xs tabular-nums text-slate-500 dark:text-muted">
              {size(r.disk_free_bytes)} libres de {size(r.disk_total_bytes)}
            </span>
          ) : undefined
        }
      >
        {alerts.map((w) => (
          <div key={w} role="status" className="flex items-start gap-2 bg-warning-subtle px-4 py-2.5 text-sm text-warning-text">
            <Icon icon={Warning} weight="fill" className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            <span>{w}</span>
          </div>
        ))}

        {r && (
          <>
            <SettingRow
              title="Base de datos"
              help={`${r.log.ops} ops (${size(r.log.ops_bytes)}) · ${r.log.snapshots} instantáneas (${size(r.log.snapshot_bytes)})`}
            >
              <div className="flex w-full items-center justify-between gap-3 sm:w-auto sm:justify-end">
                <span className="text-sm tabular-nums text-slate-600 dark:text-text-secondary">{size(r.database_bytes)}</span>
                {runAction("compact", "Compactar")}
              </div>
            </SettingRow>

            <SettingRow
              title="Adjuntos de hilos"
              help={r.archived_attachments_bytes > 0 ? `${size(r.archived_attachments_bytes)} en hilos archivados.` : "Sin adjuntos archivados."}
            >
              <div className="flex w-full items-center justify-between gap-3 sm:w-auto sm:justify-end">
                <span className="text-sm tabular-nums text-slate-600 dark:text-text-secondary">{size(r.attachments_bytes)}</span>
                {runAction(
                  "attachments",
                  "Limpiar",
                  "¿Borrar los adjuntos de los hilos archivados? No se pueden recuperar.",
                  "Borrar",
                  !r.archived_attachments_bytes,
                )}
              </div>
            </SettingRow>

            <SettingRow inline title="Modelos de dictado">
              <span className="text-sm tabular-nums text-slate-600 dark:text-text-secondary">{size(r.models_bytes)}</span>
            </SettingRow>

            <SettingRow inline title="Artefactos" help="Historial local, PDFs y vistas previas.">
              <span className="text-sm tabular-nums text-slate-600 dark:text-text-secondary">{size(r.artifacts_bytes)}</span>
            </SettingRow>

            <div>
              <SettingRow
                title="Worktrees"
                help={`${r.worktrees.length} en disco${removable.length ? ` · ${removable.length} limpiables` : ""}.`}
              >
                <div className="flex w-full items-center justify-between gap-2 sm:w-auto sm:justify-end">
                  <span className="text-sm tabular-nums text-slate-600 dark:text-text-secondary">{size(worktreesBytes)}</span>
                  <div className="flex items-center gap-2">
                    {r.worktrees.length > 0 && (
                      <Button
                        type="button"
                        variant="bare"
                        className="sm:h-8"
                        aria-expanded={showWorktrees}
                        onClick={() => setShowWorktrees((v) => !v)}
                      >
                        <Icon
                          icon={CaretRight}
                          className={`size-3.5 transition-transform duration-150 ${showWorktrees ? "rotate-90" : ""}`}
                          aria-hidden="true"
                        />
                        {showWorktrees ? "Ocultar" : "Ver"}
                      </Button>
                    )}
                    {runAction(
                      "worktrees",
                      "Limpiar",
                      `¿Eliminar ${removable.length} worktrees de ramas fusionadas o tareas cerradas?`,
                      "Eliminar",
                      !removable.length,
                    )}
                  </div>
                </div>
              </SettingRow>

              {showWorktrees && r.worktrees.length > 0 && (
                <div className="max-h-72 divide-y divide-slate-200 overflow-auto border-t border-slate-200 bg-slate-50/70 dark:divide-border dark:border-border dark:bg-raised/40">
                  {r.worktrees.map((w) => (
                    <div key={w.path} className="flex items-start justify-between gap-3 px-4 py-2">
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="truncate font-mono text-xs font-medium text-slate-900 dark:text-text">
                            {w.branch || "sin rama"}
                          </span>
                          <span className="text-xs text-slate-500 dark:text-muted">
                            {w.merged ? "fusionada" : w.closed ? "tarea cerrada" : "sin fusionar"}
                            {w.dirty ? " · con cambios" : ""}
                            {w.removable ? " · limpiable" : ""}
                          </span>
                        </div>
                        <div className="truncate text-xs text-slate-500 dark:text-muted">{w.path}</div>
                      </div>
                      <span className="shrink-0 text-xs tabular-nums text-slate-500 dark:text-muted">{size(w.bytes)}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </>
        )}
      </SettingGroup>
      <ErrorText error={report.error ?? act.error} />
    </div>
  );
}
