import { useState, type FormEvent } from "react";
import { useRelayAction, useRelayEvents } from "../../api/queries/relay";
import { relayApi, type RelayHistoryItem, type RelayLimits, type RelayNode, type RelayWebhook } from "../../api/relay";
import { askConfirm } from "../../components/confirm";
import { Button, Card, ErrorText, Input, Label, Notice, Select, StatusPill, type Tone } from "../../components/ui";

const STATUS: Record<RelayHistoryItem["status"], { label: string; tone: Tone }> = {
  pending: { label: "Pendiente", tone: "sky" },
  delivered: { label: "Entregado", tone: "green" },
  expired: { label: "Caducado", tone: "amber" },
  rejected: { label: "Rechazado", tone: "red" },
  overflow: { label: "Desbordado", tone: "red" },
};

// when formats a server timestamp for the relay screens.
export const when = (at?: string) => (at ? new Date(at).toLocaleString("es-ES", { dateStyle: "short", timeStyle: "short" }) : "—");

const REASONS: Record<string, string> = {
  size: "Supera el tamaño máximo",
  signature: "Firma o token no válidos",
  rate: "Demasiadas peticiones",
  webhook_full: "Cola del webhook llena",
  total_full: "Cola total llena",
};

const size = (n: number) => (n < 1024 ? `${n} B` : n < 1 << 20 ? `${(n / 1024).toFixed(1)} KB` : `${(n / (1 << 20)).toFixed(1)} MB`);

export function RelayHistory({ webhooks }: { webhooks: RelayWebhook[] }) {
  const [filter, setFilter] = useState("");
  const events = useRelayEvents(filter);
  const items = events.data?.events ?? [];
  const names = new Map(webhooks.map((w) => [w.id, w.name]));
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold">Historial de entregas</h3>
        <Select ariaLabel="Filtrar por webhook" className="w-full sm:w-56" value={filter} onChange={setFilter}
          options={[{ value: "", label: "Todos los webhooks" }, ...webhooks.map((w) => ({ value: w.id, label: w.name }))]} />
      </div>
      {events.isLoading && <Notice loading />}
      <ErrorText error={events.error} />
      {events.data && items.length === 0 && <Notice>Sin entregas.</Notice>}
      {items.length > 0 && (
        <ul className="max-h-96 divide-y divide-slate-200 overflow-y-auto rounded-lg border border-slate-200 dark:divide-border dark:border-border">
          {items.map((e) => (
            <li key={e.id} className="space-y-1 px-3 py-2 text-sm">
              <div className="flex flex-wrap items-center gap-2">
                <StatusPill tone={STATUS[e.status]?.tone}>{STATUS[e.status]?.label ?? e.status}</StatusPill>
                <span className="min-w-0 break-all">{names.get(e.webhook_id) ?? "Webhook eliminado"}{e.event ? ` · ${e.event}` : ""}{e.test ? " · prueba" : ""}</span>
                <span className="ml-auto text-xs text-slate-500 dark:text-muted">{when(e.received_at)} · {size(e.size)}</span>
              </div>
              {e.reason && <p className="break-words text-xs text-slate-500 dark:text-muted">{REASONS[e.reason] ?? e.reason}</p>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function NodeRow({ node }: { node: RelayNode }) {
  const revoke = useRelayAction(() => relayApi.revokeNode(node.id));
  const link = useRelayAction(() => relayApi.linkNode(node.id));
  const askRevoke = async () => {
    if (await askConfirm(`¿Revocar «${node.name}»? Dejará de recibir eventos hasta que lo vuelvas a vincular.`, "Revocar")) revoke.mutate();
  };
  return (
    <li className="space-y-1 px-3 py-2">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span className="min-w-0 break-all">{node.name}{node.local ? " (este nodo)" : ""}</span>
        {node.owner && <StatusPill>Propietario</StatusPill>}
        <StatusPill tone={node.revoked_at ? "red" : node.connected ? "green" : "slate"}>
          {node.revoked_at ? "Revocado" : node.connected ? "Conectado" : "Desconectado"}
        </StatusPill>
        <span className="ml-auto">
          {node.revoked_at
            ? <Button variant="ghost" disabled={link.isPending} onClick={() => link.mutate()}>Volver a vincular</Button>
            : !node.owner && <Button variant="danger" disabled={revoke.isPending} onClick={() => void askRevoke()}>Revocar</Button>}
        </span>
      </div>
      <ErrorText error={revoke.error ?? link.error} />
    </li>
  );
}

export function RelayNodes({ nodes }: { nodes: RelayNode[] }) {
  return (
    <div className="space-y-2">
      <h3 className="text-sm font-semibold">Nodos vinculados</h3>
      {nodes.length === 0 ? <Notice>Ningún nodo vinculado.</Notice> : (
        <ul className="divide-y divide-slate-200 rounded-lg border border-slate-200 dark:divide-border dark:border-border">
          {nodes.map((n) => <NodeRow key={n.id} node={n} />)}
        </ul>
      )}
    </div>
  );
}

// scale converts between the stored unit and the one written in the field.
const FIELDS: { key: keyof RelayLimits; label: string; scale?: number }[] = [
  { key: "retention_hours", label: "Horas que se guarda un evento" },
  { key: "pending_per_webhook", label: "Pendientes por webhook" },
  { key: "pending_total", label: "Pendientes en total" },
  { key: "max_bytes", label: "Tamaño máximo por evento (KB)", scale: 1024 },
  { key: "rate_per_minute", label: "Peticiones por minuto y webhook" },
  { key: "history_days", label: "Días de historial" },
];

export function RelayLimitsForm({ limits }: { limits: RelayLimits }) {
  // Only the edited fields are kept, so the rest follow the server.
  const [draft, setDraft] = useState<Partial<Record<keyof RelayLimits, string>>>({});
  const save = useRelayAction((body: RelayLimits) => relayApi.limits(body));
  const next = { ...limits };
  for (const f of FIELDS) {
    const text = draft[f.key];
    if (text !== undefined) next[f.key] = Number(text) * (f.scale ?? 1);
  }
  const dirty = FIELDS.some((f) => next[f.key] !== limits[f.key]);
  const valid = FIELDS.every((f) => Number.isInteger(next[f.key]) && next[f.key] > 0);
  const submit = (e: FormEvent) => { e.preventDefault(); if (dirty && valid) save.mutate(next, { onSuccess: () => setDraft({}) }); };
  return (
    <Card>
      <details>
        <summary className="cursor-pointer py-1 text-sm font-semibold">Límites</summary>
        <form onSubmit={submit} className="mt-3 space-y-3">
          <div className="grid gap-3 sm:grid-cols-2">
            {FIELDS.map((f) => (
              <Label key={f.key} text={f.label}>
                <Input type="number" min={1} step={1} inputMode="numeric"
                  value={draft[f.key] ?? String(limits[f.key] / (f.scale ?? 1))}
                  onChange={(e) => setDraft((d) => ({ ...d, [f.key]: e.target.value }))} />
              </Label>
            ))}
          </div>
          <Button type="submit" disabled={!dirty || !valid || save.isPending}>Guardar límites</Button>
          <ErrorText error={save.error} />
        </form>
      </details>
    </Card>
  );
}
