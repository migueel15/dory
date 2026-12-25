import { ArrowSquareOut, SpinnerGap } from "@phosphor-icons/react";
import { useState, type FormEvent } from "react";
import { useRelay, useRelayAction } from "../../api/queries/relay";
import { relayApi, type RelaySetup, type RelayView } from "../../api/relay";
import { askConfirm } from "../../components/confirm";
import { Icon } from "../../components/icon";
import { Button, Card, ErrorText, Input, Notice, StatusPill, type Tone } from "../../components/ui";
import { openAuth, reserveAuthWindow } from "../connectors/shared";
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
  const start = useRelayAction((v: { action: RelaySetup["action"]; win: Window | null }) =>
    relayApi.setup(v.action).then(
      (s) => {
        if (!s?.auth_url) { v.win?.close(); return; }
        try { openAuth(v.win, s.auth_url); } catch { setBlocked("El navegador ha bloqueado la ventana. Usa «Abrir Cloudflare»."); }
      },
      (e) => { v.win?.close(); throw e; },
    ),
  );
  return {
    run: (action: RelaySetup["action"]) => { setBlocked(null); start.mutate({ action, win: reserveAuthWindow() }); },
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
    <section aria-labelledby="relay-title" className="min-w-0 space-y-5">
      <div className="space-y-1">
        <div className="flex flex-wrap items-center gap-2">
          <h2 id="relay-title" className="text-lg font-semibold">Relay</h2>
          {v?.simulated && <StatusPill tone="violet">Simulado</StatusPill>}
        </div>
        <p className="text-sm text-slate-600 dark:text-muted">
          Recibe avisos de GitHub y webhooks al instante usando tu cuenta de Cloudflare. Es opcional.
        </p>
      </div>
      {relay.isLoading && <Notice loading />}
      {relay.error && !v && (
        <div className="space-y-2">
          <ErrorText error={relay.error} />
          <Button variant="ghost" onClick={() => void relay.refetch()}>Reintentar</Button>
        </div>
      )}
      {v && setup && <SetupCard setup={setup} start={start} />}
      {v && !v.configured && !setup && (
        v.available
          ? <Button onClick={() => start.run("create")} disabled={start.pending}>Crear relay</Button>
          : <Notice>Esta versión de Dory aún no puede crear relays.</Notice>
      )}
      <ErrorText error={start.error} />
      {v?.configured && (
        <>
          <RelayStatus view={v} start={start} busy={!!setup} />
          <RelayWebhooks view={v} />
          <RelayHistory webhooks={v.webhooks ?? []} />
          <RelayNodes nodes={v.nodes ?? []} />
          <RelayLimitsForm limits={v.limits} />
        </>
      )}
    </section>
  );
}

const TITLES: Record<string, string> = { create: "Creando el relay", update: "Actualizando el relay", delete: "Eliminando el relay" };
const STEPS = [
  { state: "authorizing", label: "Autorizar en Cloudflare" },
  { state: "account", label: "Elegir cuenta" },
  { state: "deploying", label: "Aplicar los cambios" },
];

function SetupCard({ setup, start }: { setup: RelaySetup; start: Start }) {
  const [url, setUrl] = useState("");
  const cancel = useRelayAction(() => relayApi.cancelSetup());
  const account = useRelayAction((id: string) => relayApi.account(id));
  const complete = useRelayAction((callback: string) => relayApi.complete(callback));
  const failed = setup.state === "failed";
  const current = STEPS.findIndex((s) => s.state === setup.state);
  const submit = (e: FormEvent) => { e.preventDefault(); if (url.trim()) complete.mutate(url.trim(), { onSuccess: () => setUrl("") }); };
  return (
    <Card className="space-y-3">
      <h3 className="text-sm font-semibold">{TITLES[setup.action]}</h3>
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
              <Button key={a.id} variant="ghost" className="max-w-full !whitespace-normal break-all" disabled={account.isPending} onClick={() => account.mutate(a.id)}>{a.name}</Button>
            ))}
          </div>
        </div>
      )}
      <div className="flex flex-wrap gap-2">
        {setup.state === "authorizing" && setup.auth_url && (
          <Button onClick={() => { try { openAuth(reserveAuthWindow(), setup.auth_url!); } catch { window.location.assign(setup.auth_url!); } }}>
            <Icon icon={ArrowSquareOut} aria-hidden="true" className="size-4" />Abrir Cloudflare
          </Button>
        )}
        {failed && <Button onClick={() => start.run(setup.action)} disabled={start.pending}>Reintentar</Button>}
        <Button variant="ghost" onClick={() => cancel.mutate()} disabled={cancel.isPending}>Cancelar</Button>
      </div>
      {setup.state === "authorizing" && (
        <details className="text-sm">
          <summary className="cursor-pointer py-1 text-slate-600 dark:text-muted">¿El navegador está en otro equipo?</summary>
          <form onSubmit={submit} className="mt-2 space-y-2">
            <p className="text-slate-600 dark:text-muted">Tras autorizar, el navegador no podrá abrir la página final. Copia su dirección completa y pégala aquí.</p>
            <Input value={url} onChange={(e) => setUrl(e.target.value)} aria-label="URL de retorno" placeholder="http://127.0.0.1:8977/oauth/callback?…" autoComplete="off" spellCheck={false} />
            <Button type="submit" variant="ghost" disabled={!url.trim() || complete.isPending}>Continuar</Button>
          </form>
        </details>
      )}
      <ErrorText error={cancel.error ?? account.error ?? complete.error} />
    </Card>
  );
}

function RelayStatus({ view, start, busy }: { view: RelayView; start: Start; busy: boolean }) {
  const connect = useRelayAction(() => relayApi.connect());
  const disconnect = useRelayAction(() => relayApi.disconnect());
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
    <Card className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <StatusPill tone={status.tone}>{status.label}</StatusPill>
          {view.account_name && <span className="text-sm font-medium">{view.account_name}</span>}
          {view.update_available && <StatusPill tone="amber">Actualización disponible</StatusPill>}
        </div>
        <div className="flex flex-wrap gap-2">
          {view.available && (
            <Button variant={view.update_available ? "default" : "ghost"} disabled={busy || start.pending} onClick={() => start.run("update")}>Actualizar</Button>
          )}
          {off
            ? <Button variant="ghost" disabled={connect.isPending} onClick={() => connect.mutate()}>Conectar</Button>
            : !view.is_owner && <Button variant="ghost" disabled={disconnect.isPending} onClick={() => disconnect.mutate()}>Desconectar</Button>}
          {view.available && <Button variant="danger" disabled={busy || start.pending} onClick={() => void remove()}>Eliminar</Button>}
        </div>
      </div>
      {view.error && <p role="alert" className="break-words text-sm text-red-600 dark:text-red-400">{view.error}</p>}
      <details className="text-xs text-slate-500 dark:text-muted">
        <summary className="cursor-pointer py-0.5 font-medium">Detalles</summary>
        <dl className="mt-2 grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 text-xs">
          {rows.filter(([, value]) => value).map(([label, value]) => (
            <div key={label} className="contents">
              <dt className="text-slate-500 dark:text-muted">{label}</dt>
              <dd className="break-all text-slate-700 dark:text-foreground">{value}</dd>
            </div>
          ))}
        </dl>
      </details>
      <ErrorText error={connect.error ?? disconnect.error} />
    </Card>
  );
}
