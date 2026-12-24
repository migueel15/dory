// GitHub repositories followed for the automations (ADR-070).
import { Plus } from "@phosphor-icons/react";
import { useState, type FormEvent, type ReactNode } from "react";
import { automationsApi, type ConnectResult, type RepoStatus } from "../../api/automations";
import { useAutomationAction, useSignalRepos } from "../../api/queries/automations";
import { askConfirm } from "../../components/confirm";
import { Icon } from "../../components/icon";
import { Button, Card, ErrorText, Input, Label, Modal, Notice, StatusPill } from "../../components/ui";

export function RelayRepos({ copy }: { copy: (text: string, label: string) => ReactNode }) {
  const repos = useSignalRepos();
  const refresh = useAutomationAction(() => automationsApi.refreshRepos());
  const [connecting, setConnecting] = useState(false);
  // The secret of a manual hook lives only here until the dialog closes.
  const [manual, setManual] = useState<ConnectResult | null>(null);
  const connected = (r: ConnectResult) => { if (r.status.hook === "manual") setManual(r); };
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold">Repositorios de GitHub</h3>
        <div className="flex flex-wrap gap-2">
          {!!repos.data?.length && <Button variant="ghost" disabled={refresh.isPending} onClick={() => refresh.mutate()}>Actualizar</Button>}
          <Button variant="ghost" onClick={() => setConnecting(true)}>
            <Icon icon={Plus} aria-hidden="true" className="size-4" />Conectar repositorio de GitHub
          </Button>
        </div>
      </div>
      {repos.isLoading && <Notice loading />}
      <ErrorText error={repos.error ?? refresh.error} />
      {repos.data?.length === 0 && <Notice>Aún no hay repositorios conectados.</Notice>}
      <ul className="space-y-2">{repos.data?.map((r) => <Repo key={r.repo} repo={r} onConnected={connected} />)}</ul>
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
  const reconnect = useAutomationAction(() => automationsApi.connectRepo(repo.repo));
  const disconnect = useAutomationAction(() => automationsApi.disconnectRepo(repo.repo));
  const ask = async () => {
    if (await askConfirm(`¿Desconectar ${repo.repo}?`, "Desconectar")) disconnect.mutate();
  };
  return (
    <li>
      <Card className="space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="min-w-0 break-all text-sm font-semibold">{repo.repo}</span>
          <StatusPill tone={repo.mode === "relay" ? "green" : "sky"}>{repo.mode === "relay" ? "Relay" : "Sondeo"}</StatusPill>
          {repo.hook === "manual" && <StatusPill>Webhook manual</StatusPill>}
          {repo.hook === "failed" && <StatusPill tone="red">Webhook fallido</StatusPill>}
        </div>
        {repo.error && <p role="alert" className="break-words text-sm text-red-600 dark:text-red-400">{repo.error}</p>}
        <div className="flex flex-wrap gap-2">
          {repo.hook === "failed" && (
            <Button variant="ghost" disabled={reconnect.isPending}
              onClick={() => reconnect.mutate(undefined, { onSuccess: (r) => { reconnect.reset(); onConnected(r); } })}>Volver a conectar</Button>
          )}
          <Button variant="ghost" disabled={disconnect.isPending} onClick={() => void ask()}>Desconectar</Button>
        </div>
        <ErrorText error={reconnect.error ?? disconnect.error} />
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
