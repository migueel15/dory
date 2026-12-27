import { Plus, SpinnerGap, X } from "@phosphor-icons/react";
import { useState, type FormEvent, type ReactNode } from "react";
import { api, type ConnectorView, type Preset } from "../../api/client";
import type { CatalogEntry, CatalogPackage } from "../../api/connectors";
import { post } from "../../api/http";
import { useUpdateConnector } from "../../api/queries/connectors";
import { EnvIcon } from "../../components/env-icon";
import { Icon } from "../../components/icon";
import { Button, ErrorText, Input, Label, Modal, Select, csv, iconButton, Segmented } from "../../components/ui";
import { nameFromCommand, nameFromURL, slugify, splitCommand, stdioURL } from "../../lib/connector-import";
import { isLocal } from "../../lib/connector-routing";
import { SCOPES, reserveAuthWindow, type NodeRow, type Scope } from "./shared";

// Created tells the page what is left to do with a new connector: probe asks
// it to store the token, if any, and to connect on the given node.
export type Created = { connector: ConnectorView; node: string; probe: boolean; win: Window | null; token?: string };
export type Transport = "http" | "stdio";

const TRANSPORTS: [Transport, string][] = [["http", "Por URL"], ["stdio", "Comando local"]];
const Hint = ({ children }: { children: ReactNode }) => <p className="text-xs text-slate-500 dark:text-muted">{children}</p>;

const TransportPicker = ({ value, onChange }: { value: Transport; onChange?: (t: Transport) => void }) =>
  onChange ? <Segmented size="sm" label="Tipo de servidor" value={value} options={TRANSPORTS} onChange={onChange} /> : null;

const ScopeField = ({ value, onChange }: { value: string; onChange: (s: Scope) => void }) => (
  <div className="space-y-1.5">
    <span className="block text-sm text-slate-600 dark:text-text-secondary">Disponible en</span>
    <Segmented size="sm" label="Ámbito" value={value as Scope} options={SCOPES} onChange={onChange} />
  </div>
);

const Footer = ({ onClose, children }: { onClose: () => void; children: ReactNode }) => (
  <div className="flex justify-end gap-2 border-t border-slate-200 pt-3 dark:border-border">
    <Button type="button" variant="ghost" onClick={onClose}>Cancelar</Button>
    {children}
  </div>
);

// useIdentity suggests the name and the slug until the user writes their own.
function useIdentity(suggested: string, initial?: { name?: string; slug?: string }) {
  const [name, setName] = useState(initial?.name);
  const [slug, setSlug] = useState(initial?.slug);
  const finalName = name ?? suggested;
  return { name: finalName, slug: slug ?? slugify(finalName), setName, setSlug: (s: string) => setSlug(slugify(s)) };
}

function IdentityFields({ id, taken }: { id: ReturnType<typeof useIdentity>; taken: boolean }) {
  return (
    <div className="space-y-1">
      <div className="grid gap-3 sm:grid-cols-2">
        <Label text="Nombre"><Input value={id.name} onChange={e => id.setName(e.target.value)} placeholder="Mi conector" /></Label>
        <Label text="Identificador"><Input value={id.slug} onChange={e => id.setSlug(e.target.value)} placeholder="mi-conector" className="font-mono" aria-invalid={taken} /></Label>
      </div>
      {taken && <p role="alert" className="text-xs text-red-600 dark:text-red-400">Ya tienes un conector con ese identificador.</p>}
    </div>
  );
}

// ConnectorForm adds a server by URL, or edits one.
export function ConnectorForm({ nodes, connector, preset, url: initialURL, existing, onTransport, onCreated, onClose }: {
  nodes: NodeRow[]; connector?: ConnectorView; preset?: Preset; url?: string; existing: ConnectorView[];
  onTransport?: (t: Transport) => void; onCreated: (c: Created) => void; onClose: () => void;
}) {
  const editing = !!connector;
  const [target, setTarget] = useState("local");
  const [error, setError] = useState<unknown>();
  const [creating, setCreating] = useState(false);
  const [url, setUrl] = useState(connector?.url ?? preset?.url ?? initialURL ?? "");
  const [scope, setScope] = useState(connector?.scope ?? preset?.scope ?? "both");
  // The registry only knows about tokens for sure: any other login is probed.
  const [auth, setAuth] = useState(preset?.auth === "bearer" || preset?.auth === "byo_oauth" ? preset.auth : "auto");
  const [token, setToken] = useState("");
  const [authServer, setAuthServer] = useState("");
  const [scopes, setScopes] = useState("");
  const id = useIdentity(nameFromURL(url.trim()), connector ?? preset);
  const update = useUpdateConnector({ onSuccess: onClose });
  const pending = creating || update.isPending;
  const taken = !editing && existing.some(c => c.slug === id.slug);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (connector) {
      update.mutate({ id: connector.id, body: { ...connector, name: id.name, url, scope } });
      return;
    }
    const node = isLocal(url) ? target : "local";
    if (node !== "local" && !nodes.some(n => n.id === node)) return setError(new Error("El nodo seleccionado ya no está conectado."));
    if (node !== "local" && auth === "byo_oauth") return setError(new Error("Configura las credenciales propias en el nodo del servidor."));
    const bearer = auth === "bearer" ? token.trim() : "";
    const probe = auth === "auto" || !!bearer;
    const body = {
      slug: id.slug, name: id.name.trim(), icon: preset?.icon ?? "plug", url: url.trim(), scope, enabled: !probe,
      auth: auth === "auto" ? "none" : auth, preset: preset?.slug ?? "",
      oauth: auth === "byo_oauth" ? { auth_server: authServer.trim(), scopes: csv(scopes) } : {},
    };
    setCreating(true);
    setError(undefined);
    const win = auth === "auto" ? reserveAuthWindow() : null;
    try {
      const created = node === "local" ? await api.createConnector(body)
        : await post<ConnectorView>(`/nodes/${encodeURIComponent(node)}/connectors`, body);
      onCreated({ connector: created, node, probe, win, token: bearer });
      onClose();
    } catch (err) {
      win?.close();
      setError(err);
    } finally { setCreating(false); }
  };

  return (
    <Modal title={connector ? `Editar ${connector.name}` : preset ? `Añadir ${preset.name}` : "Añadir servidor MCP"} onClose={onClose}>
      <form className="space-y-4" onSubmit={e => void submit(e)}>
        <TransportPicker value="http" onChange={onTransport} />
        <Label text="URL del servidor"><Input value={url} onChange={e => setUrl(e.target.value)} placeholder="https://mcp.ejemplo.com/mcp" className="font-mono text-xs" inputMode="url" autoFocus={!url} /></Label>
        {editing ? <Label text="Nombre"><Input value={id.name} onChange={e => id.setName(e.target.value)} /></Label> : <IdentityFields id={id} taken={taken} />}
        {!editing && isLocal(url) && nodes.length > 1 && (
          <Label text="Nodo donde se ejecuta el servidor">
            <Select value={target} onChange={setTarget} options={nodes.map(n => ({ value: n.id, label: n.name, icon: <EnvIcon {...n} /> }))} />
          </Label>
        )}
        {!editing && (
          <div className="space-y-2">
            <Label text="Autenticación">
              <Select value={auth} onChange={setAuth} options={[
                { value: "auto", label: "Detectar automáticamente" },
                { value: "none", label: "Ninguna" },
                { value: "oauth", label: "OAuth 2.1 (un clic)" },
                { value: "byo_oauth", label: "OAuth con credenciales propias" },
                { value: "bearer", label: "Bearer token" },
              ]} />
            </Label>
            {auth === "auto" && <Hint>Dory prueba el servidor y abre el inicio de sesión si hace falta. Si usa un token fijo, elige «Bearer token».</Hint>}
            {auth === "bearer" && (
              <>
                <Label text="Token"><Input type="password" value={token} onChange={e => setToken(e.target.value)} placeholder="Puedes añadirlo después" className="font-mono text-xs" autoComplete="new-password" /></Label>
                <Hint>Se guarda cifrado en el nodo que ejecuta la conexión.</Hint>
              </>
            )}
            {auth === "byo_oauth" && (
              <div className="grid gap-3 sm:grid-cols-2">
                <Label text="Servidor de autorización"><Input value={authServer} onChange={e => setAuthServer(e.target.value)} placeholder="https://accounts.google.com" className="font-mono text-xs" /></Label>
                <Label text="Scopes (separados por comas)"><Input value={scopes} onChange={e => setScopes(e.target.value)} placeholder="scope1, scope2" className="font-mono text-xs" /></Label>
              </div>
            )}
          </div>
        )}
        <ScopeField value={scope} onChange={setScope} />
        <ErrorText error={error ?? update.error} />
        <Footer onClose={onClose}>
          <Button disabled={pending || taken || !id.name.trim() || !url.trim() || (!editing && !id.slug)}>
            {pending && <Icon icon={SpinnerGap} className="size-4 animate-spin" />}
            {editing ? "Guardar" : auth === "auto" || (auth === "bearer" && token.trim()) ? "Añadir y conectar" : "Añadir"}
          </Button>
        </Footer>
      </form>
    </Modal>
  );
}

type EnvRow = { key: string; value: string };

// StdioForm authorizes a local command: one written by the user, or the
// package of a catalog entry.
export function StdioForm({ entry, pkg, command: initial, name, hint, node, existing, onTransport, onCreated, onClose }: {
  entry?: CatalogEntry; pkg?: CatalogPackage; command?: string; name?: string; hint?: string; node: string; existing: ConnectorView[];
  onTransport?: (t: Transport) => void; onCreated: (c: Created) => void; onClose: () => void;
}) {
  const [line, setLine] = useState(initial ?? "");
  const [scope, setScope] = useState<Scope>("both");
  const [envValues, setEnvValues] = useState<Record<string, string>>({});
  const [extra, setExtra] = useState<EnvRow[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  const words = pkg ? [pkg.command, ...(pkg.args ?? [])] : splitCommand(line);
  const id = useIdentity(words ? nameFromCommand(words) : "", entry ?? { name });
  const taken = existing.some(c => c.slug === id.slug);
  const missing = (pkg?.env_vars ?? []).some(ev => ev.is_required && !(envValues[ev.name] ?? "").trim());
  const badKey = extra.some(r => (r.key.trim() || r.value) && !/^[A-Za-z_][A-Za-z0-9_]*$/.test(r.key.trim()));
  const setRow = (i: number, row: Partial<EnvRow>) => setExtra(prev => prev.map((r, j) => j === i ? { ...r, ...row } : r));

  const authorize = async (e: FormEvent) => {
    e.preventDefault();
    if (!words?.[0]) return;
    setBusy(true);
    setError(undefined);
    try {
      const env = Object.fromEntries([
        ...Object.entries(envValues).map(([k, v]) => [k, v.trim()]).filter(([, v]) => v),
        ...extra.filter(r => r.key.trim()).map(r => [r.key.trim(), r.value]),
      ]);
      const created = await post<ConnectorView>("/connectors", {
        slug: id.slug, name: id.name.trim(), icon: entry?.icon ?? "", url: stdioURL, scope,
        enabled: false, auth: "none", preset: entry ? "catalog" : "",
        stdio: { command: words[0], args: words.slice(1), ...(Object.keys(env).length > 0 ? { env } : {}) },
        authorize_stdio: true,
      });
      await api.setConnectorEnabled(created.id, true);
      onCreated({ connector: created, node: "local", probe: false, win: null });
      onClose();
    } catch (err) {
      setError(err);
    } finally { setBusy(false); }
  };

  return (
    <Modal title={entry ? `Añadir ${entry.name}` : "Añadir servidor MCP"} onClose={onClose}>
      <form className="space-y-4" onSubmit={e => void authorize(e)}>
        <TransportPicker value="stdio" onChange={onTransport} />
        {hint && <p className="rounded-lg bg-slate-100 px-3 py-2 text-xs text-slate-700 dark:bg-raised dark:text-text-secondary">{hint}</p>}
        {pkg ? (
          <div className="break-all rounded-lg border border-slate-200 bg-slate-50 p-2.5 font-mono text-xs dark:border-border-strong dark:bg-canvas">{words?.join(" ")}</div>
        ) : (
          <div className="space-y-1">
            <Label text="Comando"><Input value={line} onChange={e => setLine(e.target.value)} placeholder="npx -y @empresa/mcp" className="font-mono text-xs" spellCheck={false} autoCapitalize="off" autoFocus={!initial} /></Label>
            {!words && <p role="alert" className="text-xs text-red-600 dark:text-red-400">Falta cerrar una comilla.</p>}
          </div>
        )}
        <IdentityFields id={id} taken={taken} />

        {(pkg?.env_vars?.length ?? 0) > 0 && (
          <div className="space-y-2">
            <span className="text-xs font-semibold text-slate-700 dark:text-text">Variables de entorno</span>
            {pkg!.env_vars!.map(ev => (
              <Label key={ev.name} text={`${ev.name}${ev.is_required ? " *" : ""}`}>
                <Input type={ev.is_secret ? "password" : "text"} value={envValues[ev.name] ?? ""} placeholder={ev.description || ev.name}
                  onChange={e => setEnvValues(prev => ({ ...prev, [ev.name]: e.target.value }))} className="font-mono text-xs" autoComplete="new-password" />
              </Label>
            ))}
          </div>
        )}
        {!pkg && (
          <div className="space-y-2">
            <span className="block text-sm text-slate-600 dark:text-text-secondary">Variables de entorno</span>
            {extra.map((row, i) => (
              <div key={i} className="flex items-center gap-2">
                <Input aria-label={`Nombre de la variable ${i + 1}`} value={row.key} onChange={e => setRow(i, { key: e.target.value })} placeholder="API_KEY" className="font-mono text-xs" spellCheck={false} autoCapitalize="off" />
                <Input aria-label={`Valor de la variable ${i + 1}`} type="password" value={row.value} onChange={e => setRow(i, { value: e.target.value })} placeholder="valor" className="font-mono text-xs" autoComplete="new-password" />
                <button type="button" className={iconButton} aria-label={`Quitar la variable ${i + 1}`} onClick={() => setExtra(prev => prev.filter((_, j) => j !== i))}><Icon icon={X} className="size-4" /></button>
              </div>
            ))}
            {badKey && <p role="alert" className="text-xs text-red-600 dark:text-red-400">Usa solo letras, números y guiones bajos en el nombre.</p>}
            <Button type="button" variant="ghost" className="px-2.5 py-1 text-xs" onClick={() => setExtra(prev => [...prev, { key: "", value: "" }])}><Icon icon={Plus} className="size-3.5" />Añadir variable</Button>
          </div>
        )}
        <ScopeField value={scope} onChange={setScope} />

        <Hint>
          Se ejecuta en <strong>{node}</strong> con los permisos de tu usuario y tendrá acceso a tus archivos. Autoriza solo comandos de confianza. El comando y las variables se guardan cifrados en este nodo.
        </Hint>
        <ErrorText error={error} />
        <Footer onClose={onClose}>
          <Button disabled={busy || taken || missing || badKey || !words?.[0] || !id.name.trim() || !id.slug}>
            {busy && <Icon icon={SpinnerGap} className="size-4 animate-spin" />}
            Autorizar y añadir
          </Button>
        </Footer>
      </form>
    </Modal>
  );
}
