// GitHub repositories followed for the automations (ADR-070).
import { Plus } from "@phosphor-icons/react";
import { useState, type FormEvent, type ReactNode } from "react";
import { automationsApi, type ConnectResult, type RepoStatus } from "../../api/automations";
import { repoName } from "../../api/client";
import { useAutomationAction, useSignalRepos } from "../../api/queries/automations";
import { useRepositories } from "../../api/queries/hooks";
import { askConfirm } from "../../components/confirm";
import { Icon } from "../../components/icon";
import { Button, Card, ErrorText, Input, Label, Modal, Notice, StatusPill } from "../../components/ui";

function friendlyRepoError(err: string): string {
  if (/returned 404\b/i.test(err)) return "GitHub devolvió 404 al consultar este repositorio o una de sus PR.";
  if (/returned 403\b/i.test(err)) return "Sin permisos suficientes en GitHub para este repositorio.";
  if (/returned 401\b/i.test(err)) return "La sesión de GitHub ha caducado o no es válida.";
  return "No se ha podido sincronizar con GitHub.";
}

export function RelayRepos({ copy }: { copy: (text: string, label: string) => ReactNode }) {
  const repos = useSignalRepos();
  const registered = useRepositories();
  const refresh = useAutomationAction(() => automationsApi.refreshRepos());
  const [connecting, setConnecting] = useState(false);
  // The secret of a manual hook lives only here until the dialog closes.
  const [manual, setManual] = useState<ConnectResult | null>(null);
  const connected = (r: ConnectResult) => { if (r.status.hook === "manual") setManual(r); };

  // Merge repos already tracked by signals with GitHub repos registered in Dory.
  const byName = new Map<string, RepoStatus>();
  for (const r of repos.data ?? []) byName.set(r.repo.toLowerCase(), r);
  for (const r of registered.data ?? []) {
    const slug = repoName(r.remote_url).toLowerCase();
    if (/^[^/\s:]+\/[^/\s]+$/.test(slug) && !byName.has(slug)) {
      byName.set(slug, { repo: slug, mode: "poll", hook: "none" } as RepoStatus);
    }
  }
  const items = [...byName.values()];

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-sm font-semibold">Repositorios de GitHub</h3>
          <p className="text-xs text-slate-500 dark:text-muted">Activa el webhook en un repositorio para recibir eventos al instante en lugar de por sondeo.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          {!!repos.data?.length && <Button variant="ghost" disabled={refresh.isPending} onClick={() => refresh.mutate()}>Comprobar ahora</Button>}
          <Button variant="ghost" onClick={() => setConnecting(true)}>
            <Icon icon={Plus} aria-hidden="true" className="size-4" />Otro repositorio
          </Button>
        </div>
      </div>
      {repos.isLoading && <Notice loading />}
      <ErrorText error={repos.error ?? refresh.error} />
      {!repos.isLoading && items.length === 0 && <Notice>No hay repositorios de GitHub registrados en Dory.</Notice>}
      <ul className="space-y-2">{items.map((r) => <Repo key={r.repo} repo={r} onConnected={connected} />)}</ul>
      {connecting && <Connect onClose={() => setConnecting(false)} onDone={(r) => { setConnecting(false); connected(r); }} />}
      {manual && (
        <Modal title={`Webhook de ${manual.status.repo}`} onClose={() => setManual(null)}>
          <p className="text-sm">Dory no ha podido crearlo. Cópialo ahora: el secreto no se volverá a mostrar.</p>
          <ol className="list-decimal space-y-1 pl-5 text-sm">
            <li>En GitHub, abre {manual.status.repo} → Settings → Webhooks → Add webhook.</li>
            <li>Pega la URL y el secreto, con Content type <code>application/json</code>.</li>
            <li>Elige «Let me select individual events», marca los de abajo y guarda.</li>
          </ol>
          {[["URL", manual.url], ["Secreto", manual.secret]].map(([label, text]) => text && (
            <div key={label} className="space-y-1">
              <span className="text-sm text-slate-600 dark:text-text-secondary">{label}</span>
              <div className="flex items-start gap-2">
                <code className="min-w-0 flex-1 break-all rounded-md bg-slate-100 px-2 py-1.5 text-xs dark:bg-raised">{text}</code>
                {copy(text, `Copiar ${label}`)}
              </div>
            </div>
          ))}
          <p className="break-words text-sm"><span className="text-slate-600 dark:text-text-secondary">Eventos: </span>{manual.events?.join(", ")}</p>
          <div className="flex justify-end"><Button onClick={() => setManual(null)}>Hecho</Button></div>
        </Modal>
      )}
    </div>
  );
}

function Repo({ repo, onConnected }: { repo: RepoStatus; onConnected: (r: ConnectResult) => void }) {
  const connect = useAutomationAction(() => automationsApi.connectRepo(repo.repo));
  const disconnect = useAutomationAction(() => automationsApi.disconnectRepo(repo.repo));
  const hasWebhook = repo.mode === "relay" || repo.hook === "manual";
  const ask = async () => {
    if (await askConfirm(`¿Desactivar el webhook de ${repo.repo}? Seguirá funcionando por sondeo.`, "Desactivar")) disconnect.mutate();
  };
  return (
    <li>
      <Card className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <span className="min-w-0 break-all text-sm font-semibold">{repo.repo}</span>
            <StatusPill tone={repo.mode === "relay" ? "green" : "slate"}>{repo.mode === "relay" ? "Webhook activo" : "Por sondeo"}</StatusPill>
            {repo.hook === "manual" && <StatusPill>Manual</StatusPill>}
            {repo.hook === "failed" && <StatusPill tone="red">Webhook fallido</StatusPill>}
          </div>
          <div className="flex flex-wrap gap-2">
            {!hasWebhook ? (
              <Button variant={repo.hook === "failed" ? "ghost" : "default"} disabled={connect.isPending}
                onClick={() => connect.mutate(undefined, { onSuccess: (r) => { connect.reset(); onConnected(r); } })}>
                {connect.isPending ? "Activando…" : repo.hook === "failed" ? "Reintentar" : "Activar webhook"}
              </Button>
            ) : (
              <Button variant="ghost" disabled={disconnect.isPending} onClick={() => void ask()}>Desactivar</Button>
            )}
          </div>
        </div>
        {repo.error && (
          <p role="alert" className="break-words text-xs text-amber-700 dark:text-amber-400" title={repo.error}>
            {friendlyRepoError(repo.error)}
          </p>
        )}
        <ErrorText error={connect.error ?? disconnect.error} />
      </Card>
    </li>
  );
}

function Connect({ onClose, onDone }: { onClose: () => void; onDone: (r: ConnectResult) => void }) {
  const [repo, setRepo] = useState("");
  const connect = useAutomationAction((name: string) => automationsApi.connectRepo(name));
  const ready = /^[^/\s]+\/[^/\s]+$/.test(repo.trim());
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (ready && !connect.isPending) connect.mutate(repo.trim(), { onSuccess: (r) => { connect.reset(); onDone(r); } });
  };
  return (
    <Modal title="Conectar repositorio de GitHub" onClose={onClose}>
      <form onSubmit={submit} className="space-y-3">
        <Label text="Repositorio"><Input autoFocus value={repo} onChange={(e) => setRepo(e.target.value)} placeholder="propietario/repositorio" autoComplete="off" spellCheck={false} /></Label>
        <ErrorText error={connect.error} />
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose}>Cancelar</Button>
          <Button type="submit" disabled={!ready || connect.isPending}>Conectar</Button>
        </div>
      </form>
    </Modal>
  );
}
