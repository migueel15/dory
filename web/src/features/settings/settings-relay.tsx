import { ArrowSquareOut, SpinnerGap } from "@phosphor-icons/react";
import { useState, type FormEvent } from "react";
import { useRelay, useRelayAction } from "../../api/queries/relay";
import { relayApi, type RelaySetup, type RelayView } from "../../api/relay";
import { askConfirm } from "../../components/confirm";
import { Icon } from "../../components/icon";
import { Button, ErrorText, Input, Notice, SettingGroup, SettingRow, StatusPill, Switch, type Tone } from "../../components/ui";
import { openAuth, reserveAuthWindow } from "../connectors/shared";
import { retryNode, takesOwnership } from "./relay-update";
import type { SectionProps } from "./settings-node";
import { RelayHistory, RelayLimitsForm, RelayNodes, when } from "./settings-relay-more";
import { RelayWebhooks } from "./settings-relay-webhooks";

const STATUS: Record<RelayView["status"], { label: string; tone: Tone }> = {
  none: { label: "Sin relay", tone: "slate" },
  connected: { label: "Conectado", tone: "green" },
  connecting: { label: "Conectando", tone: "sky" },
  offline: { label: "Sin conexión", tone: "amber" },
  revoked: { label: "Nodo revocado", tone: "red" },
  disconnected: { label: "Desconectado", tone: "slate" },
};

// useStartSetup asks for a Cloudflare consent: the window is reserved during
// the click so the browser does not block it, and then sent to auth_url.
function useStartSetup() {
  const [blocked, setBlocked] = useState<unknown>(null);
  const start = useRelayAction((v: { action: RelaySetup["action"]; node?: string; win: Window | null }) =>
    relayApi.setup(v.action, v.node).then(
      (s) => {
        if (!s?.auth_url) { v.win?.close(); return; }
        try { openAuth(v.win, s.auth_url); } catch { setBlocked("El navegador ha bloqueado la ventana. Usa «Abrir Cloudflare»."); }
      },
      (e) => { v.win?.close(); throw e; },
    ),
  );
  return {
    // node runs an update on that node: the owner, or the one that becomes it.
    run: (action: RelaySetup["action"], node?: string) => { setBlocked(null); start.mutate({ action, node, win: reserveAuthWindow() }); },
    pending: start.isPending,
    error: (start.error ?? blocked) as unknown,
  };
}
type Start = ReturnType<typeof useStartSetup>;

// RelaySettings is the "Relay" section: the optional Worker of the user's
// Cloudflare account that receives webhooks (ADR-069). Global to the mesh.
export function RelaySettings(_: SectionProps) {
  const relay = useRelay();
  const start = useStartSetup();
  const v = relay.data;
  const setup = v?.setup && v.setup.state !== "done" ? v.setup : undefined;
  return (
    <div className="min-w-0 space-y-6">
      {relay.isLoading && <Notice loading />}
      {relay.error && !v && (
        <div className="space-y-2">
          <ErrorText error={relay.error} />
          <Button variant="ghost" className="sm:h-8" onClick={() => void relay.refetch()}>Reintentar</Button>
        </div>
      )}
      {v && setup && <SetupCard key={`${setup.action} ${setup.node ?? ""}`} setup={setup} start={start} view={v} />}
      {v && !v.configured && !setup && (
        <SettingGroup title="Relay" action={v.simulated ? <StatusPill tone="violet">Simulado</StatusPill> : undefined}>
          <SettingRow
            title="Relay personal"
            help="Recibe avisos de GitHub y webhooks al instante usando tu cuenta de Cloudflare. Es opcional."
          >
            {v.available
              ? <Button className="sm:h-8" onClick={() => start.run("create")} disabled={start.pending}>Crear relay</Button>
              : <StatusPill tone="slate">No disponible</StatusPill>}
          </SettingRow>
        </SettingGroup>
      )}
      <ErrorText error={start.error} />
      {v?.configured && (
        <>
          <RelayStatus view={v} start={start} busy={!!setup} />
          <RelayWebhooks view={v} />
          <RelayHistory webhooks={v.webhooks ?? []} />
          <RelayNodes nodes={v.nodes ?? []} busy={!!setup || start.pending} onOwn={v.available ? (node) => start.run("update", node) : undefined} />
          <RelayLimitsForm limits={v.limits} />
        </>
      )}
    </div>
  );
}

const TITLES: Record<string, string> = { create: "Creando el relay", update: "Actualizando el relay", delete: "Eliminando el relay" };
const STEPS = [
  { state: "authorizing", label: "Autorizar en Cloudflare" },
  { state: "account", label: "Elegir cuenta" },
  { state: "deploying", label: "Aplicar los cambios" },
];

function SetupCard({ setup, start, view }: { setup: RelaySetup; start: Start; view: RelayView }) {
  // Decided once: the owner changes just before the operation ends.
  const [taking] = useState(() => takesOwnership(setup, view));
  const node = view.nodes?.find((n) => (setup.node ? n.id === setup.node : n.local))?.name;
  const [url, setUrl] = useState("");
  const cancel = useRelayAction(() => relayApi.cancelSetup());
  const account = useRelayAction((id: string) => relayApi.account(id));
  const complete = useRelayAction((callback: string) => relayApi.complete(callback));
  const failed = setup.state === "failed";
  const current = STEPS.findIndex((s) => s.state === setup.state);
  const submit = (e: FormEvent) => { e.preventDefault(); if (url.trim()) complete.mutate(url.trim(), { onSuccess: () => setUrl("") }); };
  return (
    <SettingGroup title={taking ? `Haciendo propietario a «${node || "otro nodo"}»` : TITLES[setup.action]}>
      <div className="space-y-3 px-4 py-3">
        {!failed && (
          <ol className="space-y-1 text-sm" aria-label="Progreso">
            {STEPS.map((s, i) => (
              <li key={s.state} aria-current={i === current ? "step" : undefined}
                className={`flex items-center gap-2 ${i === current ? "font-medium" : "text-slate-500 dark:text-muted"}`}>
                <span className="grid size-4 shrink-0 place-items-center text-xs">
                  {i === current && s.state !== "account" ? <Icon icon={SpinnerGap} aria-hidden="true" className="size-4 animate-spin" /> : i < current ? "✓" : i + 1}
                </span>
                {s.label}
              </li>
            ))}
          </ol>
        )}
        {!failed && setup.step && <p role="status" className="text-sm text-slate-600 dark:text-muted">{setup.step}</p>}
        {failed && <p role="alert" className="break-words text-sm text-red-600 dark:text-red-400">{setup.error || "No se ha podido completar."}</p>}
        {setup.state === "account" && (
          <div className="space-y-2">
            <p className="text-sm">¿En qué cuenta?</p>
            <div className="flex flex-wrap gap-2">
              {setup.accounts?.map((a) => (
                <Button key={a.id} variant="ghost" className="max-w-full !whitespace-normal break-all sm:h-8" disabled={account.isPending} onClick={() => account.mutate(a.id)}>{a.name}</Button>
              ))}
            </div>
          </div>
        )}
        <div className="flex flex-wrap gap-2">
          {setup.state === "authorizing" && setup.auth_url && (
            <Button className="sm:h-8" onClick={() => { try { openAuth(reserveAuthWindow(), setup.auth_url!); } catch { window.location.assign(setup.auth_url!); } }}>
              <Icon icon={ArrowSquareOut} aria-hidden="true" className="size-4" />Abrir Cloudflare
            </Button>
          )}
          {failed && <Button className="sm:h-8" onClick={() => start.run(setup.action, retryNode(setup, view, taking))} disabled={start.pending}>Reintentar</Button>}
          <Button variant="ghost" className="sm:h-8" onClick={() => cancel.mutate()} disabled={cancel.isPending}>Cancelar</Button>
        </div>
        {setup.state === "authorizing" && (
          <details className="text-sm">
            <summary className="cursor-pointer py-1 text-slate-600 dark:text-muted">¿El navegador está en otro equipo?</summary>
            <form onSubmit={submit} className="mt-2 space-y-2">
              <p className="text-slate-600 dark:text-muted">Tras autorizar, el navegador no podrá abrir la página final. Copia su dirección completa y pégala aquí.</p>
              <Input value={url} onChange={(e) => setUrl(e.target.value)} aria-label="URL de retorno" placeholder="http://127.0.0.1:8977/oauth/callback?…" autoComplete="off" spellCheck={false} />
              <Button type="submit" variant="ghost" className="sm:h-8" disabled={!url.trim() || complete.isPending}>Continuar</Button>
            </form>
          </details>
        )}
        <ErrorText error={cancel.error ?? account.error ?? complete.error} />
      </div>
    </SettingGroup>
  );
}

function RelayStatus({ view, start, busy }: { view: RelayView; start: Start; busy: boolean }) {
  const connect = useRelayAction(() => relayApi.connect());
  const disconnect = useRelayAction(() => relayApi.disconnect());
  const autoHook = useRelayAction((checked: boolean) => relayApi.limits({ auto_hook: checked }));
  const status = STATUS[view.status] ?? STATUS.none;
  const owner = view.nodes?.find((n) => n.id === view.owner_node)?.name;
  const off = view.status === "disconnected" || view.status === "revoked";
  const remove = async () => {
    const ok = await askConfirm("¿Eliminar el relay? Se borran el Worker de Cloudflare, sus eventos pendientes y los webhooks. Los servicios que envíen a esas URL empezarán a fallar.", "Eliminar");
    if (ok) start.run("delete");
  };
  const rows: [string, string | undefined][] = [
    ["Cuenta", view.account_name],
    ["URL", view.url],
    ["Versión", view.version],
    ["Pendientes", String(view.pending)],
    ["Último contacto", when(view.last_contact_at ?? undefined)],
    ["Nodo propietario", view.is_owner ? "Este nodo" : owner],
  ];
  return (
    <div className="space-y-2">
      <SettingGroup title="Estado" action={view.simulated ? <StatusPill tone="violet">Simulado</StatusPill> : undefined}>
        <SettingRow
          title={view.account_name || "Relay personal"}
          help={view.error ? <span role="alert" className="text-red-600 dark:text-red-400">{view.error}</span> : "Recibe avisos de GitHub y webhooks al instante."}
        >
          <div className="flex flex-wrap items-center gap-2">
            <StatusPill tone={status.tone}>{status.label}</StatusPill>
            {view.update_available && <StatusPill tone="amber">Actualización disponible</StatusPill>}
            {view.available && view.update_available && (
              <Button className="sm:h-8" disabled={busy || start.pending} onClick={() => start.run("update", view.owner_node)}>Actualizar</Button>
            )}
            {off
              ? <Button variant="ghost" className="sm:h-8" disabled={connect.isPending} onClick={() => connect.mutate()}>Conectar</Button>
              : !view.is_owner && <Button variant="ghost" className="sm:h-8" disabled={disconnect.isPending} onClick={() => disconnect.mutate()}>Desconectar</Button>}
            {view.available && <Button variant="danger" className="sm:h-8" disabled={busy || start.pending} onClick={() => void remove()}>Eliminar</Button>}
          </div>
        </SettingRow>
        <SettingRow
          title="Activar webhook al vincular un repositorio"
          help="Crea el webhook de GitHub automáticamente cuando añadas un proyecto o repositorio con el relay configurado."
          inline
        >
          <Switch
            label="Activar webhook al vincular un repositorio"
            checked={!!view.limits.auto_hook}
            disabled={autoHook.isPending}
            onChange={(checked) => autoHook.mutate(checked)}
          />
        </SettingRow>
        <div className="px-4 py-2.5">
          <details className="text-xs text-slate-500 dark:text-muted">
            <summary className="cursor-pointer py-0.5 font-medium">Detalles</summary>
            <dl className="mt-2 grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 text-xs">
              {rows.filter(([, value]) => value).map(([label, value]) => (
                <div key={label} className="contents">
                  <dt className="text-slate-500 dark:text-muted">{label}</dt>
                  <dd className="break-all font-mono text-slate-700 dark:text-text">{value}</dd>
                </div>
              ))}
            </dl>
          </details>
        </div>
      </SettingGroup>
      <ErrorText error={connect.error ?? disconnect.error ?? autoHook.error} />
    </div>
  );
}
