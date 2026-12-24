import { ArrowsClockwise, CaretLeft, Check, CopySimple, Eye, EyeSlash, Plug, SpinnerGap } from "@phosphor-icons/react";
import { useState } from "react";
import type { ConnectorView, Preset } from "../../api/client";
import { useNode } from "../../api/queries/hooks";
import { useConnectConnector, useCreateConnector, useSaveConnectorCredentials } from "../../api/queries/connectors";
import { Icon } from "../../components/icon";
import { Button, ErrorText, Input, Label, Modal, copyText } from "../../components/ui";
import { isLocal } from "../../lib/connector-routing";
import { openAuth, reserveAuthWindow, shortUrl } from "./shared";

export function ByoWizard({ preset, connector, redirectUri, onClose }: { preset: Preset; connector?: ConnectorView; redirectUri: string; onClose: () => void }) {
  const [step, setStep] = useState(connector ? 2 : 1);
  const [clientId, setClientId] = useState(connector?.oauth.client_id ?? "");
  const [clientSecret, setClientSecret] = useState("");
  const [showSecret, setShowSecret] = useState(false);
  const [url, setUrl] = useState(connector?.url ?? preset.url);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<unknown>();
  const create = useCreateConnector();
  const save = useSaveConnectorCredentials();
  const connect = useConnectConnector();
  const name = connector?.name ?? preset.name;
  const slug = connector?.slug ?? preset.slug;
  const pending = create.isPending || save.isPending || connect.isPending;

  const copy = async () => {
    if (await copyText(redirectUri)) {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    }
  };

  const finish = async () => {
    setError(undefined);
    const win = reserveAuthWindow();
    try {
      let id = connector?.id;
      if (!id) {
        const created = await create.mutateAsync({
          slug, name, icon: preset.icon ?? "plug", url, scope: preset.scope, enabled: true, auth: "byo_oauth", preset: preset.slug,
          oauth: { ...(preset.oauth ?? {}), client_id: clientId.trim() },
        });
        id = created.id;
      }
      await save.mutateAsync({ id, body: { client_id: clientId.trim(), client_secret: clientSecret } });
      const { auth_url } = await connect.mutateAsync(id);
      openAuth(win, auth_url);
      onClose();
    } catch (e) {
      win?.close();
      setError(e);
    }
  };

  const steps = ["Google Cloud", "Credenciales", "Conectar"];
  return (
    <Modal title={`${name} · credenciales propias`} onClose={onClose}>
      <div className="space-y-4">
        <ol className="flex items-center gap-1 text-[0.6875rem] font-medium">
          {steps.map((label, i) => (
            <li key={label} className="flex flex-1 items-center gap-1">
              <span className={`grid size-5 shrink-0 place-items-center rounded-full ${i + 1 <= step ? "bg-slate-900 text-white dark:bg-accent-subtle dark:text-accent-text" : "bg-slate-200 text-slate-500 dark:bg-raised dark:text-muted"}`}>{i + 1}</span>
              <span className={i + 1 === step ? "text-slate-900 dark:text-text" : "text-slate-400 dark:text-muted"}>{label}</span>
              {i < steps.length - 1 && <span className="h-px flex-1 bg-slate-200 dark:bg-border" />}
            </li>
          ))}
        </ol>

        {step === 1 && (
          <div className="space-y-3 text-sm text-slate-600 dark:text-text-secondary">
            <ol className="ml-5 list-decimal space-y-1.5 text-xs">
              <li>Abre <a href="https://console.cloud.google.com/apis/credentials" target="_blank" rel="noreferrer" className="text-accent underline underline-offset-2 dark:text-accent-text">Google Cloud Console · Credenciales</a>.</li>
              <li>Crea o elige un proyecto y habilita la API del servicio.</li>
              <li>Crea una <strong>ID de cliente de OAuth</strong> de tipo «Aplicación web».</li>
              <li>En «URIs de redirección autorizados», añade exactamente esta dirección:</li>
            </ol>
            <div className="flex items-center gap-2 rounded-md border border-slate-200 bg-slate-50 p-2 dark:border-border-strong dark:bg-canvas">
              <code className="min-w-0 flex-1 break-all font-mono text-xs">{redirectUri || "—"}</code>
              <Button type="button" variant="ghost" className="shrink-0 px-2 py-1 text-xs" onClick={() => void copy()}>
                {copied ? <><Icon icon={Check} className="size-3.5" />Copiado</> : <><Icon icon={CopySimple} className="size-3.5" />Copiar</>}
              </Button>
            </div>
          </div>
        )}

        {step === 2 && (
          <div className="space-y-3">
            <Label text="Client ID"><Input value={clientId} onChange={(e) => setClientId(e.target.value)} placeholder="1234567890-abc.apps.googleusercontent.com" className="font-mono text-xs" autoFocus /></Label>
            <div className="space-y-1">
              <Label text="Client Secret">
                <div className="relative">
                  <Input type={showSecret ? "text" : "password"} value={clientSecret} onChange={(e) => setClientSecret(e.target.value)} placeholder={connector?.has_client_secret ? "Dejar vacío para conservar el actual" : "GOCSPX-…"} className="pr-10 font-mono text-xs" autoComplete="new-password" />
                  <button type="button" aria-label={showSecret ? "Ocultar secreto" : "Mostrar secreto"} onClick={() => setShowSecret((v) => !v)} className="absolute right-1 top-1/2 grid size-8 -translate-y-1/2 place-items-center text-slate-500 hover:text-slate-900 dark:text-muted dark:hover:text-white">
                    {showSecret ? <Icon icon={EyeSlash} className="size-4" /> : <Icon icon={Eye} className="size-4" />}
                  </button>
                </div>
              </Label>
            </div>
            <Label text="URL del endpoint MCP"><Input value={url} onChange={(e) => setUrl(e.target.value)} className="font-mono text-xs" /></Label>
          </div>
        )}

        {step === 3 && (
          <div className="space-y-3 text-sm text-slate-600 dark:text-text-secondary">
            <p>Guardaremos las credenciales cifradas en este nodo y abriremos Google para autorizar {name}.</p>
            <dl className="space-y-1.5 rounded-md border border-slate-200 bg-slate-50 p-3 text-xs dark:border-border-strong dark:bg-canvas">
              <div className="flex justify-between gap-3"><dt className="text-slate-500 dark:text-muted">Client ID</dt><dd className="truncate font-mono">{clientId || "—"}</dd></div>
              <div className="flex justify-between gap-3"><dt className="text-slate-500 dark:text-muted">Secret</dt><dd>{clientSecret || connector?.has_client_secret ? "Guardado" : "—"}</dd></div>
              <div className="flex justify-between gap-3"><dt className="text-slate-500 dark:text-muted">Endpoint</dt><dd className="truncate font-mono">{shortUrl(url)}</dd></div>
            </dl>
          </div>
        )}

        <ErrorText error={error} />
        <div className="flex items-center gap-2 border-t border-slate-200 pt-3 dark:border-border">
          {step > (connector ? 2 : 1) && (
            <Button type="button" variant="ghost" onClick={() => setStep((s) => s - 1)}><Icon icon={CaretLeft} className="size-4" />Atrás</Button>
          )}
          <div className="ml-auto flex items-center gap-2">
            <Button type="button" variant="ghost" onClick={onClose}>Cancelar</Button>
            {step < 3 ? (
              <Button type="button" disabled={step === 2 && !clientId.trim()} onClick={() => setStep((s) => s + 1)}>Continuar</Button>
            ) : (
              <Button type="button" disabled={pending || !clientId.trim() || (!connector?.has_client_secret && !clientSecret)} onClick={() => void finish()}>
                {pending ? <Icon icon={SpinnerGap} className="size-4 animate-spin" /> : <Icon icon={Plug} className="size-4" />}
                Conectar con Google
              </Button>
            )}
          </div>
        </div>
      </div>
    </Modal>
  );
}

export function BearerDialog({ connector, onClose }: { connector: ConnectorView; onClose: () => void }) {
  const [token, setToken] = useState("");
  const [show, setShow] = useState(false);
  const { data: self } = useNode();
  const remote = isLocal(connector.url) && connector.owner_node && connector.owner_node !== self?.node.id;
  const save = useSaveConnectorCredentials({ onSuccess: onClose });
  return (
    <Modal title={`Credenciales de ${connector.name}`} onClose={onClose}>
      <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); save.mutate({ id: connector.id, node: remote ? connector.owner_node : undefined, body: { bearer_token: token.trim() } }); }}>
        <Label text="Bearer token">
          <div className="relative">
            <Input type={show ? "text" : "password"} value={token} onChange={(e) => setToken(e.target.value)} placeholder="token" className="pr-10 font-mono text-xs" autoFocus autoComplete="new-password" />
            <button type="button" aria-label={show ? "Ocultar token" : "Mostrar token"} onClick={() => setShow((v) => !v)} className="absolute right-1 top-1/2 grid size-8 -translate-y-1/2 place-items-center text-slate-500 hover:text-slate-900 dark:text-muted dark:hover:text-white">
              {show ? <Icon icon={EyeSlash} className="size-4" /> : <Icon icon={Eye} className="size-4" />}
            </button>
          </div>
        </Label>
        <p className="text-xs text-slate-500 dark:text-muted">El token se guarda cifrado en el nodo que ejecuta la conexión.</p>
        <ErrorText error={save.error} />
        <div className="flex justify-end gap-2 border-t border-slate-200 pt-3 dark:border-border">
          <Button type="button" variant="ghost" onClick={onClose}>Cancelar</Button>
          <Button disabled={save.isPending || !token.trim()}><Icon icon={ArrowsClockwise} className="size-4" />Guardar</Button>
        </div>
      </form>
    </Modal>
  );
}
