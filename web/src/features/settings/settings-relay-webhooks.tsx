import { Check, Copy, Plus } from "@phosphor-icons/react";
import { useState, type FormEvent } from "react";
import { useRelayAction } from "../../api/queries/relay";
import { relayApi, type NewRelayWebhook, type RelayView, type RelayWebhook, type RelayWebhookSecret } from "../../api/relay";
import { askConfirm, askConfirmWithOption } from "../../components/confirm";
import { Icon } from "../../components/icon";
import { RelayRepos } from "./settings-relay-repos";
import { Button, Card, copyText, ErrorText, Input, Label, Modal, Notice, Select, StatusPill } from "../../components/ui";

const AUTH: Record<string, string> = { github: "firma de GitHub", bearer: "bearer", hmac: "firma HMAC" };
const TEST_STATUS: Record<string, string> = {
  pending: "enviada, pendiente de entrega",
  delivered: "entregada",
  expired: "caducada",
  rejected: "rechazada",
  overflow: "descartada: la cola está llena",
};

function CopyButton({ text, label }: { text: string; label: string }) {
  const [done, setDone] = useState(false);
  return (
    <Button type="button" variant="ghost" className="shrink-0 px-2.5" aria-label={label} title={label}
      onClick={async () => { if (await copyText(text)) { setDone(true); setTimeout(() => setDone(false), 1500); } }}>
      <Icon icon={done ? Check : Copy} aria-hidden="true" className="size-4" />
    </Button>
  );
}

function curlExample(url: string, auth: RelayWebhook["auth"], secret: string) {
  const body = `'{"hola":"mundo"}'`;
  if (auth === "bearer") {
    return `curl -X POST '${url}' \\\n  -H 'Authorization: Bearer ${secret}' \\\n  -H 'Content-Type: application/json' \\\n  -d ${body}`;
  }
  return `ts=$(date +%s); body=${body}
sig=$(printf '%s.%s' "$ts" "$body" | openssl dgst -sha256 -hmac '${secret}' | sed 's/^.* //')
curl -X POST '${url}' \\
  -H "X-Dory-Timestamp: $ts" -H "X-Dory-Signature: sha256=$sig" \\
  -H 'Content-Type: application/json' -d "$body"`;
}

// The secret lives only in this component's parent state until the dialog closes.
function SecretModal({ value, onClose }: { value: RelayWebhookSecret; onClose: () => void }) {
  const { webhook, secret } = value;
  const curl = webhook.kind === "generic" ? curlExample(webhook.url, webhook.auth, secret) : "";
  const row = (label: string, text: string) => (
    <div className="space-y-1">
      <span className="text-sm text-slate-600 dark:text-text-secondary">{label}</span>
      <div className="flex items-start gap-2">
        <code className="min-w-0 flex-1 break-all rounded-md bg-slate-100 px-2 py-1.5 text-xs dark:bg-raised">{text}</code>
        <CopyButton text={text} label={`Copiar ${label}`} />
      </div>
    </div>
  );
  return (
    <Modal title={`Secreto de ${webhook.name}`} onClose={onClose}>
      <p className="text-sm">Cópialo ahora: no se volverá a mostrar.</p>
      {row("URL", webhook.url)}
      {row("Secreto", secret)}
      {webhook.kind === "github" && (
        <p className="text-sm text-slate-600 dark:text-muted">En GitHub, añade un webhook al repositorio {webhook.repo} con esta URL y este secreto.</p>
      )}
      {curl && (
        <div className="space-y-1">
          <div className="flex items-center justify-between gap-2">
            <span className="text-sm text-slate-600 dark:text-text-secondary">Ejemplo</span>
            <CopyButton text={curl} label="Copiar ejemplo" />
          </div>
          <pre className="overflow-x-auto rounded-md bg-slate-100 p-2 text-xs dark:bg-raised">{curl}</pre>
        </div>
      )}
      <div className="flex justify-end"><Button onClick={onClose}>Hecho</Button></div>
    </Modal>
  );
}

function NewWebhookModal({ onClose, onCreated }: { onClose: () => void; onCreated: (s: RelayWebhookSecret) => void }) {
  const [name, setName] = useState("");
  const [kind, setKind] = useState<RelayWebhook["kind"]>("github");
  const [auth, setAuth] = useState<"bearer" | "hmac">("bearer");
  const [repo, setRepo] = useState("");
  const create = useRelayAction((body: NewRelayWebhook) => relayApi.createWebhook(body));
  const ready = !!name.trim() && (kind !== "github" || /^[^/\s]+\/[^/\s]+$/.test(repo.trim()));
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!ready || create.isPending) return;
    create.mutate(
      { name: name.trim(), kind, auth: kind === "github" ? "github" : auth, repo: kind === "github" ? repo.trim() : "" },
      { onSuccess: (s) => { create.reset(); onCreated(s); } },
    );
  };
  return (
    <Modal title="Nuevo webhook" onClose={onClose}>
      <form onSubmit={submit} className="space-y-3">
        <Label text="Nombre"><Input autoFocus value={name} onChange={(e) => setName(e.target.value)} autoComplete="off" /></Label>
        <div className="space-y-1 text-sm">
          <span className="text-slate-600 dark:text-text-secondary">Tipo</span>
          <Select ariaLabel="Tipo" value={kind} onChange={(v) => setKind(v as RelayWebhook["kind"])}
            options={[{ value: "github", label: "GitHub" }, { value: "generic", label: "Genérico" }]} />
        </div>
        {kind === "github" ? (
          <Label text="Repositorio"><Input value={repo} onChange={(e) => setRepo(e.target.value)} placeholder="propietario/repositorio" autoComplete="off" spellCheck={false} /></Label>
        ) : (
          <div className="space-y-1 text-sm">
            <span className="text-slate-600 dark:text-text-secondary">Autenticación</span>
            <Select ariaLabel="Autenticación" value={auth} onChange={(v) => setAuth(v as "bearer" | "hmac")}
              options={[{ value: "bearer", label: "Token bearer" }, { value: "hmac", label: "Firma HMAC" }]} />
          </div>
        )}
        <ErrorText error={create.error} />
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose}>Cancelar</Button>
          <Button type="submit" disabled={!ready || create.isPending}>Crear</Button>
        </div>
      </form>
    </Modal>
  );
}

function WebhookRow({ hook, onSecret }: { hook: RelayWebhook; onSecret: (s: RelayWebhookSecret) => void }) {
  const toggle = useRelayAction((enabled: boolean) => relayApi.updateWebhook(hook.id, { enabled }));
  const test = useRelayAction(() => relayApi.testWebhook(hook.id));
  const rotate = useRelayAction((revokeNow: boolean) => relayApi.rotateWebhook(hook.id, revokeNow));
  const remove = useRelayAction(() => relayApi.deleteWebhook(hook.id));
  const askRotate = async () => {
    const r = await askConfirmWithOption(
      `¿Rotar el secreto de «${hook.name}»? El anterior seguirá valiendo 24 horas.`,
      "Invalidar el secreto anterior al momento", "Rotar", false,
    );
    if (r) rotate.mutate(r.checked, { onSuccess: (s) => { rotate.reset(); onSecret(s); } });
  };
  const askRemove = async () => {
    if (await askConfirm(`¿Eliminar «${hook.name}»? Los servicios que envíen a su URL empezarán a fallar.`, "Eliminar")) remove.mutate();
  };
  const problems = [
    hook.rejected > 0 && `Rechazados: ${hook.rejected}`,
    hook.expired > 0 && `Caducados: ${hook.expired}`,
    hook.overflowed > 0 && `Desbordados: ${hook.overflowed}`,
  ].filter(Boolean);
  return (
    <li>
      <Card className="space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="min-w-0 break-all text-sm font-semibold">{hook.name}</span>
          <StatusPill tone={hook.enabled ? "green" : "slate"}>{hook.enabled ? "Activo" : "En pausa"}</StatusPill>
          {!hook.synced && <StatusPill tone="amber">Sin sincronizar</StatusPill>}
        </div>
        <p className="break-all text-xs text-slate-500 dark:text-muted">
          {hook.kind === "github" ? `GitHub · ${hook.repo}` : "Genérico"} · {AUTH[hook.auth]}
        </p>
        <div className="flex items-center gap-2">
          <code className="min-w-0 flex-1 truncate rounded-md bg-slate-100 px-2 py-1.5 text-xs dark:bg-raised" title={hook.url}>{hook.url}</code>
          <CopyButton text={hook.url} label="Copiar URL" />
        </div>
        <p className="text-xs text-slate-600 dark:text-muted">{[`Pendientes: ${hook.pending}`, ...problems].join(" · ")}</p>
        <div className="flex flex-wrap gap-2">
          <Button variant="ghost" disabled={toggle.isPending} onClick={() => toggle.mutate(!hook.enabled)}>{hook.enabled ? "Pausar" : "Activar"}</Button>
          <Button variant="ghost" disabled={test.isPending || !hook.enabled} onClick={() => test.mutate()}>{test.isPending ? "Probando…" : "Probar"}</Button>
          <Button variant="ghost" disabled={rotate.isPending} onClick={() => void askRotate()}>Rotar secreto</Button>
          <Button variant="danger" disabled={remove.isPending} onClick={() => void askRemove()}>Eliminar</Button>
        </div>
        {test.data && <p role="status" className="text-sm">Prueba {TEST_STATUS[test.data.status] ?? test.data.status}.</p>}
        <ErrorText error={toggle.error ?? test.error ?? rotate.error ?? remove.error} />
      </Card>
    </li>
  );
}

export function RelayWebhooks({ view }: { view: RelayView }) {
  const [creating, setCreating] = useState(false);
  const [secret, setSecret] = useState<RelayWebhookSecret | null>(null);
  const hooks = view.webhooks ?? [];
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold">Webhooks</h3>
        <Button variant="ghost" onClick={() => setCreating(true)}>
          <Icon icon={Plus} aria-hidden="true" className="size-4" />Nuevo webhook
        </Button>
      </div>
      {hooks.length === 0 && <Notice>Aún no hay webhooks.</Notice>}
      <ul className="space-y-2">
        {hooks.map((h) => <WebhookRow key={h.id} hook={h} onSecret={setSecret} />)}
      </ul>
      {creating && <NewWebhookModal onClose={() => setCreating(false)} onCreated={(s) => { setCreating(false); setSecret(s); }} />}
      {secret && <SecretModal value={secret} onClose={() => setSecret(null)} />}
      <RelayRepos copy={(text, label) => <CopyButton text={text} label={label} />} />
    </div>
  );
}
