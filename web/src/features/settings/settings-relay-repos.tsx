// GitHub repositories followed for the automations (ADR-070).
import { Plus } from "@phosphor-icons/react";
import { useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent, type ReactNode } from "react";
import { automationsApi, type ConnectResult, type RepoStatus } from "../../api/automations";
import { repoName } from "../../api/client";
import { useAutomationAction, useSignalRepos } from "../../api/queries/automations";
import { useRepositories } from "../../api/queries/hooks";
import { qk } from "../../api/queries/keys";
import { askConfirm } from "../../components/confirm";
import { Icon } from "../../components/icon";
import { Button, ErrorText, Input, Label, Modal, Notice, SettingGroup, StatusPill } from "../../components/ui";

function friendlyRepoError(err: string): string {
  if (/returned 404\b/i.test(err)) return "GitHub devolvió 404 al consultar este repositorio o una de sus PR.";
  if (/returned 403\b/i.test(err)) return "Sin permisos suficientes en GitHub para este repositorio.";
  if (/returned 401\b/i.test(err)) return "La sesión de GitHub ha caducado o no es válida.";
  return "No se ha podido sincronizar con GitHub.";
}

export function RelayRepos({ copy }: { copy: (text: string, label: string) => ReactNode }) {
  const qc = useQueryClient();
  const repos = useSignalRepos();
  const registered = useRepositories();
  const refresh = useAutomationAction(() => automationsApi.refreshRepos());
  const [connecting, setConnecting] = useState(false);
  const [confirmBulk, setConfirmBulk] = useState(false);
  const [bulkPending, setBulkPending] = useState(false);
  const [bulkError, setBulkError] = useState<unknown>(null);
  // The secret of a manual hook lives only here until the dialog closes.
  const [manual, setManual] = useState<ConnectResult | null>(null);
  const connected = (r: ConnectResult) => { if (r.status.hook === "manual") setManual(r); };

  const byName = new Map<string, RepoStatus>();
  for (const r of repos.data ?? []) byName.set(r.repo.toLowerCase(), r);

  // Only show repositories with an active, manual or failed webhook.
  const activeOrFailed = [...byName.values()]
    .filter((r) => r.mode === "relay" || r.hook === "manual" || r.hook === "failed")
    .sort((a, b) => a.repo.localeCompare(b.repo));

  // Dory project repositories that do not have a webhook yet.
  const unconnected: string[] = [];
  const seen = new Set<string>();
  for (const r of registered.data ?? []) {
    const slug = repoName(r.remote_url).toLowerCase();
    if (!/^[^/\s:]+\/[^/\s]+$/.test(slug) || seen.has(slug)) continue;
    seen.add(slug);
    const cur = byName.get(slug);
    if (!cur || (cur.mode !== "relay" && cur.hook !== "manual")) {
      unconnected.push(slug);
    }
  }
  unconnected.sort((a, b) => a.localeCompare(b));

  const activateAll = async () => {
    if (!unconnected.length || bulkPending) return;
    setConfirmBulk(false);
    setBulkPending(true);
    setBulkError(null);
    let firstErr: unknown = null;
    for (const slug of unconnected) {
      try {
        await automationsApi.connectRepo(slug);
      } catch (e) {
        if (!firstErr) firstErr = e;
      }
    }
    await Promise.all([
      qc.invalidateQueries({ queryKey: qk.signalRepos() }),
      qc.invalidateQueries({ queryKey: qk.relay() }),
    ]);
    if (firstErr) setBulkError(firstErr);
    setBulkPending(false);
  };

  return (
    <div className="space-y-2">
      <SettingGroup
        title="Repositorios de GitHub"
        action={
          <div className="flex flex-wrap items-center gap-2">
            {activeOrFailed.length > 0 && (
              <Button variant="ghost" className="sm:h-8" disabled={refresh.isPending} onClick={() => refresh.mutate()}>Comprobar</Button>
            )}
            {unconnected.length > 0 && (
              <Button variant="ghost" className="sm:h-8" disabled={bulkPending} onClick={() => setConfirmBulk(true)}>
                {bulkPending ? "Activando…" : "Activar todos"}
              </Button>
            )}
            <Button variant="ghost" className="sm:h-8" onClick={() => setConnecting(true)}>
              <Icon icon={Plus} aria-hidden="true" className="size-3.5" />Añadir
            </Button>
          </div>
        }
      >
        {repos.isLoading ? (
          <div className="px-4 py-3"><Notice loading /></div>
        ) : activeOrFailed.length === 0 ? (
          <div className="px-4 py-3"><Notice>Ningún repositorio tiene webhook activo. Sin webhook, GitHub funciona por sondeo.</Notice></div>
        ) : (
          activeOrFailed.map((r) => <RepoRow key={r.repo} repo={r} onConnected={connected} />)
        )}
      </SettingGroup>
      <ErrorText error={repos.error ?? refresh.error ?? bulkError} />
      {confirmBulk && (
        <Modal title="Activar webhooks de GitHub" onClose={() => setConfirmBulk(false)}>
          <p className="text-sm text-slate-600 dark:text-text-secondary">
            Se creará un webhook en GitHub para los siguientes repositorios:
          </p>
          <ul className="max-h-60 divide-y divide-slate-200 overflow-y-auto rounded-lg border border-slate-200 font-mono text-xs dark:divide-border dark:border-border">
            {unconnected.map((slug) => (
              <li key={slug} className="px-3 py-2 text-slate-900 dark:text-text">{slug}</li>
            ))}
          </ul>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={() => setConfirmBulk(false)}>Cancelar</Button>
            <Button type="button" disabled={bulkPending} onClick={() => void activateAll()}>
              {bulkPending ? "Activando…" : `Activar (${unconnected.length})`}
            </Button>
          </div>
        </Modal>
      )}
      {connecting && (
        <Connect
          suggestions={unconnected}
          onClose={() => setConnecting(false)}
          onDone={(r) => { setConnecting(false); connected(r); }}
        />
      )}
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

function RepoRow({ repo, onConnected }: { repo: RepoStatus; onConnected: (r: ConnectResult) => void }) {
  const connect = useAutomationAction(() => automationsApi.connectRepo(repo.repo));
  const disconnect = useAutomationAction(() => automationsApi.disconnectRepo(repo.repo));
  const hasWebhook = repo.mode === "relay" || repo.hook === "manual";
  const ask = async () => {
    if (await askConfirm(`¿Desactivar el webhook de ${repo.repo}? Seguirá funcionando por sondeo.`, "Desactivar")) disconnect.mutate();
  };
  return (
    <div className="space-y-1.5 px-4 py-2.5">
      <div className="flex min-h-9 flex-wrap items-center justify-between gap-2 sm:min-h-0">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <span className="min-w-0 break-all font-mono text-sm font-medium text-slate-900 dark:text-text">{repo.repo}</span>
          {repo.mode === "relay" && <StatusPill tone="green">Webhook activo</StatusPill>}
          {repo.hook === "manual" && <StatusPill>Manual</StatusPill>}
          {repo.hook === "failed" && <StatusPill tone="red">Webhook fallido</StatusPill>}
        </div>
        <div className="flex shrink-0 flex-wrap gap-2">
          {!hasWebhook ? (
            <Button variant="ghost" className="sm:h-8" disabled={connect.isPending}
              onClick={() => connect.mutate(undefined, { onSuccess: (r) => { connect.reset(); onConnected(r); } })}>
              {connect.isPending ? "Activando…" : "Reintentar"}
            </Button>
          ) : (
            <Button variant="ghost" className="sm:h-8" disabled={disconnect.isPending} onClick={() => void ask()}>Desactivar</Button>
          )}
        </div>
      </div>
      {repo.error && (
        <p role="alert" className="break-words text-xs text-amber-700 dark:text-amber-400" title={repo.error}>
          {friendlyRepoError(repo.error)}
        </p>
      )}
      <ErrorText error={connect.error ?? disconnect.error} />
    </div>
  );
}

function Connect({ suggestions, onClose, onDone }: { suggestions: string[]; onClose: () => void; onDone: (r: ConnectResult) => void }) {
  const [repo, setRepo] = useState("");
  const connect = useAutomationAction((name: string) => automationsApi.connectRepo(name));
  const ready = /^[^/\s]+\/[^/\s]+$/.test(repo.trim());
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (ready && !connect.isPending) connect.mutate(repo.trim(), { onSuccess: (r) => { connect.reset(); onDone(r); } });
  };
  return (
    <Modal title="Añadir repositorio de GitHub" onClose={onClose}>
      <form onSubmit={submit} className="space-y-3">
        {suggestions.length > 0 && (
          <div className="space-y-1.5">
            <span className="text-xs font-medium text-slate-500 dark:text-muted">Repositorios de Dory sin webhook</span>
            <div className="flex flex-wrap gap-1.5">
              {suggestions.map((slug) => (
                <Button
                  key={slug}
                  type="button"
                  variant={repo.trim().toLowerCase() === slug ? "default" : "ghost"}
                  className="font-mono text-xs sm:h-8"
                  disabled={connect.isPending}
                  onClick={() => setRepo(slug)}
                >
                  {slug}
                </Button>
              ))}
            </div>
          </div>
        )}
        <Label text="Repositorio">
          <Input autoFocus value={repo} onChange={(e) => setRepo(e.target.value)} placeholder="propietario/repositorio" autoComplete="off" spellCheck={false} />
        </Label>
        <ErrorText error={connect.error} />
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose}>Cancelar</Button>
          <Button type="submit" disabled={!ready || connect.isPending}>{connect.isPending ? "Activando…" : "Activar"}</Button>
        </div>
      </form>
    </Modal>
  );
}
