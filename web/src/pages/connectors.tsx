import { useQueries } from "@tanstack/react-query";
import { get, post } from "../api/http";
import { api } from "../api/client";
import { useMesh, useNode } from "../api/queries/hooks";
import {
  ArrowsClockwise, CaretLeft, Check, CheckCircle, CopySimple, DotsThree, Eye, EyeSlash, Plug, Plus, SpinnerGap,
  WarningCircle,
} from "@phosphor-icons/react";
import { useEffect, useMemo, useState } from "react";
import type { ConnectorView, Preset } from "../api/client";
import {
  useConnectConnector, useConnectorPresets, useConnectors, useCreateConnector, useDeleteConnector,
  useDisconnectConnector, useSaveConnectorCredentials, useSetConnectorEnabled, useTestConnector, useUpdateConnector,
} from "../api/queries/connectors";
import { askConfirm } from "../components/confirm";
import { ContextMenu } from "../components/context-menu";
import { Button, Card, ErrorText, Input, Label, Modal, Notice, PageHeader, Select, StatusPill, copyText, csv, errMsg, iconButton, type Tone } from "../components/ui";

const AUTH_LABELS: Record<string, string> = {
  none: "Sin autenticación",
  oauth: "OAuth 2.1",
  byo_oauth: "Credenciales propias",
  bearer: "Bearer token",
};

const SCOPE_LABELS: Record<string, string> = { chat: "Chat", code: "Código", both: "Ambos" };

// Local SVG assets from https://github.com/gilbarbara/logos
const logos = new Map([
  ["notion", "notion"], ["linear", "linear-icon"], ["figma", "figma"], ["sentry", "sentry-icon"],
  ["google-calendar", "google-calendar"], ["gmail", "google-gmail"], ["google-drive", "google-drive"],
]);

function imageSource(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length > 128 * 1024) return;
  if (/^data:image\/(png|jpeg|webp|svg\+xml);base64,[A-Za-z0-9+/]+=*$/.test(value)) return value;
  if (!value.startsWith("https://")) return;
  try {
    const url = new URL(value);
    if (!url.username && !url.password && !url.search && !url.hash && !isLocal(value)) return value;
  } catch { return; }
}

function ConnectorLogo({ provider, icon }: { provider: string; icon?: string }) {
  const logo = logos.get(provider);
  const [failed, setFailed] = useState<string[]>([]);
  const src = [imageSource(icon), logo && `/connectors/${logo}.svg`].find(url => url && !failed.includes(url));
  return (
    <span aria-hidden="true" className={`grid size-10 shrink-0 place-items-center rounded-xl ${src
      ? "bg-white ring-1 ring-inset ring-slate-200"
      : "bg-slate-100 text-slate-500 dark:bg-raised dark:text-text-secondary"}`}>
      {src ? <img alt="" referrerPolicy="no-referrer" onError={() => setFailed(prev => [...prev, src])} src={src} className="size-6 object-contain" /> : <Plug className="size-5" />}
    </span>
  );
}

function shortUrl(raw: string): string {
  try {
    const u = new URL(raw);
    return u.host + u.pathname.replace(/\/$/, "");
  } catch {
    return raw;
  }
}

function slugify(raw: string): string {
  return raw
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function statusOf(c: ConnectorView): { label: string; tone: Tone; title?: string } {
  if (!c.enabled) return { label: "Desactivado", tone: "slate" };
  switch (c.status) {
    case "connected": return { label: "Conectado", tone: "green" };
    case "needs_auth": return { label: "Requiere login", tone: "amber" };
    case "error": return { label: "Error", tone: "red", title: c.last_error };
    case "disabled": return { label: "Desactivado", tone: "slate" };
    default: return { label: c.auth === "none" ? "Sin probar" : "Sin conectar", tone: "slate" };
  }
}

function presetOf(c: ConnectorView, presets: Preset[] | undefined): Preset {
  return presets?.find((p) => p.slug === c.preset) ?? {
    slug: c.slug,
    name: c.name,
    icon: c.icon,
    url: c.url,
    scope: c.scope,
    auth: c.auth,
    oauth: c.oauth,
  };
}

// Connectors is the catalog of remote MCP servers: one login in Dory serves
// every agent, with a scope (Chat, Código or both) and a per-node state.
export function Connectors() {
  const list = useConnectors({ refetchInterval: 30000 });
  const [importing, setImporting] = useState(false);
  const presets = useConnectorPresets();
  const [filter, setFilter] = useState<"all" | "chat" | "code">("all");
  const [addOpen, setAddOpen] = useState(false);
  const [custom, setCustom] = useState<{ connector?: ConnectorView; preset?: Preset }>();
  const [byo, setByo] = useState<{ preset: Preset; connector?: ConnectorView }>();
  const [bearer, setBearer] = useState<ConnectorView>();
  const [menu, setMenu] = useState<{ x: number; y: number; connector: ConnectorView }>();
  const [waiting, setWaiting] = useState<Record<string, boolean>>({});
  const [results, setResults] = useState<Record<string, { ok: boolean; text: string }>>({});
  const [addError, setAddError] = useState<unknown>();

  const create = useCreateConnector({ onSuccess: () => setAddOpen(false), onError: setAddError });
  const update = useUpdateConnector();
  const enable = useSetConnectorEnabled();
  const remove = useDeleteConnector();
  const disconnect = useDisconnectConnector();
  const connect = useConnectConnector();
  const test = useTestConnector();

  const all = list.data ?? [];
  const shown = useMemo(
    () => all.filter((c) => filter === "all" || c.scope === filter || c.scope === "both"),
    [all, filter],
  );

  // A successful callback reaches us as a `connector` event and refreshes the
  // list; when the entry says connected, the card stops waiting.
  useEffect(() => {
    if (!list.data) return;
    setWaiting((cur) => {
      let changed = false;
      const next = { ...cur };
      for (const c of list.data) if ((c.local_auth || c.status === "error" && !c.owner_node) && next[c.id]) { delete next[c.id]; changed = true; }
      return changed ? next : cur;
    });
  }, [list.data]);

  useEffect(() => {
    if (!Object.values(waiting).some(Boolean)) return;
    const t = window.setTimeout(() => setWaiting({}), 3 * 60_000);
    return () => window.clearTimeout(t);
  }, [waiting]);

  const startConnect = async (c: ConnectorView) => {
    if (c.auth === "byo_oauth" && !c.has_client_secret) {
      setByo({ preset: presetOf(c, presets.data?.presets), connector: c });
      return;
    }
    const win = nativeAuth() ? null : window.open("", "_blank");
    setWaiting((w) => ({ ...w, [c.id]: true }));
    try {
      const { auth_url } = await connect.mutateAsync(c.id);
      openAuth(win, auth_url);
    } catch (e) {
      win?.close();
      setWaiting((w) => { const n = { ...w }; delete n[c.id]; return n; });
      setResults((r) => ({ ...r, [c.id]: { ok: false, text: errMsg(e) } }));
    }
  };

  const runTest = (c: ConnectorView) => {
    test.mutate(c.id, {
      onSuccess: (r) => setResults((prev) => ({ ...prev, [c.id]: { ok: true, text: `${r.count} ${r.count === 1 ? "herramienta disponible" : "herramientas disponibles"}` } })),
      onError: (e) => setResults((prev) => ({ ...prev, [c.id]: { ok: false, text: errMsg(e) } })),
    });
  };

  const openCredentials = (c: ConnectorView) => {
    if (c.auth === "byo_oauth") setByo({ preset: presetOf(c, presets.data?.presets), connector: c });
    else setBearer(c);
  };

  const canAuthorize = (c: ConnectorView) => !isLocal(c.url) || !c.owner_node || c.owner_node === mesh?.node_id;
  const actionsFor = (c: ConnectorView) => [
    { label: "Probar conexión", run: () => runTest(c) },
    ...(canAuthorize(c) && (c.auth === "byo_oauth" || c.auth === "bearer") ? [{ label: "Configurar credenciales", run: () => openCredentials(c) }] : []),
    ...(c.auth === "oauth" || c.auth === "byo_oauth" ? [{ label: "Desconectar", run: () => disconnect.mutate(c.id), disabled: !c.local_auth }] : []),
    { label: "Editar", run: () => setCustom({ connector: c }) },
    { label: "Eliminar", run: () => { void askConfirm(`¿Eliminar el conector ${c.name}?`, "Eliminar").then((ok) => ok && remove.mutate(c.id)); }, danger: true, separated: true },
  ];

  const { data: mesh } = useMesh({ refetchInterval: 10000 });
  const { data: self } = useNode();
  const nodes = [
    { id: "local", name: self?.node.name || "Este nodo" },
    ...(mesh?.peers ?? []).filter(p => p.connected && !p.disabled && !p.revoked && !p.incompatible),
  ];
  const discovery = useQueries({ queries: nodes.map(n => ({
    queryKey: ["connector-discovery", n.id], queryFn: () => get<Discovery>(discoveryPath(n.id)),
    refetchInterval: 60000, retry: false, gcTime: 0,
  })) });
  const [discovering, setDiscovering] = useState(false);
  const detected = discovery.flatMap((q, i) => (q.data?.items ?? []).map(item => ({ ...item, node: nodes[i] })));
  const warnings = discovery.flatMap((q, i) => q.isError ? [nodes[i].name] :
    (q.data?.warnings ?? []).map(source => nodes[i].name + " · " + source));

  return (
    <div className="space-y-3">
      <PageHeader title="Conectores MCP">
        <Button variant="ghost" onClick={() => setDiscovering(true)}>Detectados ({detected.length})</Button>
        <Button variant="ghost" onClick={() => setImporting(true)}>Importar JSON</Button>
        <Button onClick={() => { setAddError(undefined); setAddOpen(true); }}>
          <Plus weight="regular" className="size-4" />Añadir conector
        </Button>
      </PageHeader>

      <div className="flex flex-wrap items-center gap-2">
        {(["all", "chat", "code"] as const).map((f) => (
          <button
            key={f}
            type="button"
            onClick={() => setFilter(f)}
            className={`rounded-full border px-3 py-1 text-xs font-medium transition-colors ${
              filter === f
                ? "border-slate-900 bg-slate-900 text-white dark:border-accent-border dark:bg-accent-subtle dark:text-accent-text"
                : "border-slate-200 bg-white text-slate-600 hover:border-slate-300 hover:text-slate-900 dark:border-border-strong dark:bg-canvas dark:text-text-secondary dark:hover:bg-raised dark:hover:text-text"
            }`}
          >
            {f === "all" ? "Todos" : SCOPE_LABELS[f]}
          </button>
        ))}
        <span className="ml-auto text-xs text-slate-500 dark:text-muted">
          {all.length} {all.length === 1 ? "conector" : "conectores"}
        </span>
      </div>

      {discovering && <DiscoveryModal rows={detected} existing={all} local={mesh?.node_id ?? self?.node.id}
        warnings={warnings} loading={discovery.some(q => q.isFetching)}
        refresh={() => discovery.forEach(q => void q.refetch())}
        onClose={() => setDiscovering(false)} />}
      {importing && <ImportModal existing={all} node={self?.node.name ?? "este nodo"} onClose={() => setImporting(false)} />}
      <ErrorText error={list.error ?? presets.error} />

      {shown.length > 0 && (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {shown.map((c) => (
            <ConnectorCard
              key={c.id}
              connector={c}
              mesh={mesh} self={self?.node.name}
              waiting={!!waiting[c.id]}
              result={results[c.id]}
              disabled={enable.isPending || update.isPending}
              onConnect={() => void startConnect(c)}
              onCredentials={() => openCredentials(c)}
              onToggle={() => enable.mutate({ id: c.id, enabled: !c.enabled })}
              onScope={(scope) => update.mutate({ id: c.id, body: { ...c, scope } })}
              onMenu={(x, y) => setMenu({ x, y, connector: c })}
            />
          ))}
        </div>
      )}

      {list.isSuccess && all.length === 0 && (
        <Notice>Sin conectores configurados.</Notice>
      )}
      {list.isSuccess && all.length > 0 && shown.length === 0 && <Notice>No hay conectores en este ámbito.</Notice>}

      {menu && (
        <ContextMenu x={menu.x} y={menu.y} actions={actionsFor(menu.connector)} onClose={() => setMenu(undefined)} label="Acciones del conector" />
      )}

      {addOpen && (
        <AddConnectorModal
          presets={presets.data?.presets}
          existing={new Set(all.map((c) => c.preset || c.slug))}
          loading={presets.isPending}
          error={addError ?? presets.error ?? create.error}
          onPickStandard={(p) => {
            setAddError(undefined);
            create.mutate({ slug: p.slug, name: p.name, icon: p.icon ?? "", url: p.url, scope: p.scope, enabled: true, auth: p.auth, preset: p.slug, oauth: p.oauth ?? {} });
          }}
          onPickGoogle={(p) => { setAddOpen(false); setByo({ preset: p }); }}
          onPickCustom={(p) => { setAddOpen(false); setCustom({ preset: p }); }}
          onClose={() => setAddOpen(false)}
        />
      )}

      {custom && (
        <ConnectorForm connector={custom.connector} preset={custom.preset} onClose={() => setCustom(undefined)} />
      )}

      {byo && (
        <ByoWizard
          preset={byo.preset}
          connector={byo.connector}
          redirectUri={presets.data?.redirect_uri ?? ""}
          onClose={() => setByo(undefined)}
        />
      )}

      {bearer && <BearerDialog connector={bearer} onClose={() => setBearer(undefined)} />}
    </div>
  );
}

function ConnectorCard({ mesh, self, connector: c, waiting, result, disabled, onConnect, onCredentials, onToggle, onScope, onMenu }: {
  mesh?: import("../api/mesh").Mesh; self?: string;
  connector: ConnectorView;
  waiting: boolean;
  result?: { ok: boolean; text: string };
  disabled: boolean;
  onConnect: () => void;
  onCredentials: () => void;
  onToggle: () => void;
  onScope: (scope: string) => void;
  onMenu: (x: number, y: number) => void;
}) {
  const local = isLocal(c.url);
  const remote = c.owner_node && mesh && mesh.node_id !== c.owner_node && (local || !c.local_auth);
  const peer = mesh?.peers?.find(p => p.id === c.owner_node);
  const offline = remote && peer && (!peer.connected || peer.disabled || peer.revoked || peer.incompatible);
  const status = c.enabled && offline ? { label: "Nodo desconectado", tone: "amber" as const, title: peer.name } : statusOf(c);
  const route = remote ? peer?.name || c.owner_node.slice(0, 8) : self || "Este nodo";
  const canAuthorize = !(local && remote);
  const needsConnect = canAuthorize && (c.auth === "oauth" || c.auth === "byo_oauth") && (!c.connected || !c.local_auth);
  return (
    <Card className={c.enabled ? undefined : "opacity-60"}>
      <div className="flex items-start gap-3">
        <ConnectorLogo icon={c.icon} provider={logos.has(c.preset) ? c.preset : c.slug} />
        <div className="min-w-0 flex-1 space-y-2">
          <div className="flex items-start gap-2">
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-semibold">{c.name}</p>
              <p className="truncate text-xs text-slate-500 dark:text-muted" title={c.url}>{shortUrl(c.url)}</p>
            </div>
            <span title={status.title}>
              <StatusPill tone={status.tone}>
                {status.tone === "green" && <Check aria-hidden="true" weight="bold" className="mr-1 inline size-3" />}
                {status.label}
              </StatusPill>
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-500 dark:text-muted">
            <span>{c.preset?.startsWith("discovery:") ? c.preset.slice(10) : c.preset === "import-json" ? "Archivo JSON" : c.preset && c.preset !== "custom" ? "Plantilla" : "Manual"}</span>
            <span>{AUTH_LABELS[c.auth] ?? c.auth}</span>
            {c.connected && !offline && <span>{c.tool_count} herramientas</span>}
          </div>
          <div className="flex flex-wrap justify-between gap-2 rounded-lg bg-slate-50 px-3 py-2 text-xs dark:bg-raised">
            <span>{local ? "HTTP local" : "HTTP remoto"}</span>
            <strong>{remote ? "Vía malla · " : "Directo · "}{route}</strong>
          </div>

          {!offline && c.status === "error" && c.last_error && (
            <p className="truncate text-xs text-red-600 dark:text-red-400" title={c.last_error}>{c.last_error}</p>
          )}

          <div className="inline-flex rounded-md border border-slate-200 p-0.5 dark:border-border-strong" role="group" aria-label="Ámbito del conector">
            {(["chat", "code", "both"] as const).map((s) => (
              <button
                key={s}
                type="button"
                disabled={disabled}
                aria-pressed={c.scope === s}
                onClick={() => onScope(s)}
                className={`rounded px-2 py-0.5 text-[0.6875rem] font-medium transition-colors disabled:opacity-50 ${
                  c.scope === s
                    ? "bg-slate-900 text-white dark:bg-accent-subtle dark:text-accent-text"
                    : "text-slate-600 hover:bg-slate-100 dark:text-text-secondary dark:hover:bg-raised"
                }`}
              >
                {SCOPE_LABELS[s]}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-2 border-t border-slate-100 pt-2 dark:border-border">
            <button
              type="button"
              role="switch"
              aria-checked={c.enabled}
              disabled={disabled}
              onClick={onToggle}
              className={`relative h-5 w-9 shrink-0 rounded-full transition-colors disabled:opacity-50 ${c.enabled ? "bg-emerald-500" : "bg-slate-300 dark:bg-border-strong"}`}
              title={c.enabled ? "Desactivar conector" : "Activar conector"}
            >
              <span className={`absolute left-0.5 top-0.5 size-4 rounded-full bg-white shadow transition-transform ${c.enabled ? "translate-x-4" : "translate-x-0.5"}`} />
            </button>
            <span className="text-xs text-slate-500 dark:text-muted">{c.enabled ? "Activo" : "Desactivado"}</span>

            <div className="ml-auto flex items-center gap-1">
              {waiting ? (
                <span className="flex items-center gap-1 text-xs text-amber-600 dark:text-amber-400"><SpinnerGap className="size-3.5 animate-spin" />Esperando autorización…</span>
              ) : canAuthorize && c.auth === "bearer" && !c.local_auth ? (
                <Button variant="ghost" className="px-2 py-1 text-xs" onClick={onCredentials}>Credenciales</Button>
              ) : needsConnect ? (
                <Button className="px-2.5 py-1 text-xs" onClick={onConnect}>{remote ? "Autorizar aquí" : "Conectar"}</Button>
              ) : null}
              <button
                type="button"
                aria-label={`Acciones de ${c.name}`}
                onClick={(e) => {
                  const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
                  onMenu(r.right, r.bottom + 4);
                }}
                className={iconButton}
              >
                <DotsThree weight="bold" className="size-5" />
              </button>
            </div>
          </div>

          {result && (
            <p className={`flex items-start gap-1 text-xs ${result.ok ? "text-emerald-600 dark:text-emerald-400" : "text-red-600 dark:text-red-400"}`}>
              {result.ok ? <CheckCircle className="mt-0.5 size-3.5 shrink-0" /> : <WarningCircle className="mt-0.5 size-3.5 shrink-0" />}
              <span className="min-w-0 break-words">{result.text}</span>
            </p>
          )}
        </div>
      </div>
    </Card>
  );
}

function AddConnectorModal({ presets, existing, loading, error, onPickStandard, onPickGoogle, onPickCustom, onClose }: {
  presets: Preset[] | undefined;
  existing: Set<string>;
  loading: boolean;
  error: unknown;
  onPickStandard: (p: Preset) => void;
  onPickGoogle: (p: Preset) => void;
  onPickCustom: (p: Preset) => void;
  onClose: () => void;
}) {
  const standard = (presets ?? []).filter((p) => p.auth === "oauth");
  const google = (presets ?? []).filter((p) => p.auth === "byo_oauth");
  const custom = presets?.find((p) => p.slug === "custom");
  const button = (p: Preset, onClick: () => void) => {
    const added = existing.has(p.slug);
    return (
      <button
        key={p.slug}
        type="button"
        disabled={added}
        onClick={onClick}
        className="flex w-full items-center gap-3 rounded-xl border border-slate-200 p-3 text-left transition-colors transition-colors enabled:hover:border-slate-300 enabled:hover:bg-slate-50 disabled:opacity-50 dark:border-border dark:enabled:hover:border-border-strong dark:enabled:hover:bg-raised"
      >
        <ConnectorLogo provider={p.slug} />
        <span className="flex-1 text-sm font-medium">{p.slug === "custom" ? "Servidor personalizado" : p.name}</span>
        {added ? <Check className="size-4" aria-label="Añadido" /> : <Plus className="size-4 text-slate-400" />}
      </button>
    );
  };
  return (
    <Modal title="Añadir conector" onClose={onClose}>
      <div className="space-y-4">
        <section className="space-y-2">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-400 dark:text-muted">OAuth</h3>
          {loading && <p className="text-sm text-slate-500 dark:text-muted">Cargando…</p>}
          <div className="grid gap-2 sm:grid-cols-2">{standard.map((p) => button(p, () => onPickStandard(p)))}</div>
        </section>
        {google.length > 0 && (
          <section className="space-y-2">
            <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-400 dark:text-muted">Google · credenciales propias</h3>
            <div className="grid gap-2 sm:grid-cols-2">{google.map((p) => button(p, () => onPickGoogle(p)))}</div>
          </section>
        )}
        <section className="space-y-2">
          {custom ? button(custom, () => onPickCustom(custom)) : (
            <Button variant="ghost" disabled><Plug className="size-4" />Personalizado (URL)</Button>
          )}
        </section>
        <ErrorText error={error} />
      </div>
    </Modal>
  );
}

function ConnectorForm({ connector, preset, onClose }: { connector?: ConnectorView; preset?: Preset; onClose: () => void }) {
  const editing = !!connector;
  const [name, setName] = useState(connector?.name ?? "");
  const [slug, setSlug] = useState(connector?.slug ?? "");
  const [slugTouched, setSlugTouched] = useState(editing);
  const [url, setUrl] = useState(connector?.url ?? preset?.url ?? "");
  const [scope, setScope] = useState(connector?.scope ?? preset?.scope ?? "both");
  const [auth, setAuth] = useState(connector?.auth ?? preset?.auth ?? "none");
  const [authServer, setAuthServer] = useState(connector?.oauth.auth_server ?? "");
  const [scopes, setScopes] = useState((connector?.oauth.scopes ?? []).join(", "));
  const create = useCreateConnector({ onSuccess: onClose });
  const update = useUpdateConnector({ onSuccess: onClose });
  const pending = create.isPending || update.isPending;
  const finalSlug = editing ? connector.slug : (slugTouched ? slug : slugify(name));

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (editing && connector) {
      update.mutate({ id: connector.id, body: { ...connector, name, url, scope } });
      return;
    }
    const oauth = auth === "byo_oauth"
      ? { auth_server: authServer.trim(), scopes: csv(scopes) }
      : auth === "oauth" ? {} : {};
    create.mutate({ slug: finalSlug, name, icon: preset?.icon ?? "plug", url, scope, enabled: true, auth, preset: preset?.slug && preset.slug !== "custom" ? preset.slug : "", oauth });
  };

  return (
    <Modal title={editing ? `Editar ${connector.name}` : "Nuevo conector"} onClose={onClose}>
      <form className="space-y-3" onSubmit={submit}>
        <Label text="Nombre"><Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Mi conector" autoFocus /></Label>
        {!editing && (
          <Label text="Identificador (slug)">
            <Input value={slugTouched ? slug : slugify(name)} onChange={(e) => { setSlugTouched(true); setSlug(slugify(e.target.value)); }} placeholder="mi-conector" className="font-mono" />
          </Label>
        )}
        <Label text="URL del servidor MCP"><Input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://mcp.ejemplo.com/mcp" className="font-mono text-xs" /></Label>
        {!editing && (
          <Label text="Autenticación">
            <Select
              value={auth}
              onChange={setAuth}
              options={[
                { value: "none", label: "Ninguna" },
                { value: "oauth", label: "OAuth 2.1 (un clic)" },
                { value: "byo_oauth", label: "OAuth con credenciales propias" },
                { value: "bearer", label: "Bearer token" },
              ]}
            />
          </Label>
        )}
        {!editing && auth === "byo_oauth" && (
          <div className="grid gap-3 sm:grid-cols-2">
            <Label text="Servidor de autorización"><Input value={authServer} onChange={(e) => setAuthServer(e.target.value)} placeholder="https://accounts.google.com" className="font-mono text-xs" /></Label>
            <Label text="Scopes (separados por comas)"><Input value={scopes} onChange={(e) => setScopes(e.target.value)} placeholder="scope1, scope2" className="font-mono text-xs" /></Label>
          </div>
        )}
        <div className="space-y-1.5">
          <span className="text-sm text-slate-600 dark:text-text-secondary">Ámbito</span>
          <div className="inline-flex rounded-md border border-slate-200 p-0.5 dark:border-border-strong">
            {(["chat", "code", "both"] as const).map((s) => (
              <button
                key={s}
                type="button"
                onClick={() => setScope(s)}
                className={`rounded px-3 py-1 text-xs font-medium transition-colors ${scope === s ? "bg-slate-900 text-white dark:bg-accent-subtle dark:text-accent-text" : "text-slate-600 hover:bg-slate-100 dark:text-text-secondary dark:hover:bg-raised"}`}
              >
                {SCOPE_LABELS[s]}
              </button>
            ))}
          </div>
        </div>
        <ErrorText error={create.error ?? update.error} />
        <div className="flex justify-end gap-2 border-t border-slate-200 pt-3 dark:border-border">
          <Button type="button" variant="ghost" onClick={onClose}>Cancelar</Button>
          <Button disabled={pending || !name.trim() || !url.trim() || (!editing && !finalSlug)}>{editing ? "Guardar" : "Añadir"}</Button>
        </div>
      </form>
    </Modal>
  );
}

function ByoWizard({ preset, connector, redirectUri, onClose }: { preset: Preset; connector?: ConnectorView; redirectUri: string; onClose: () => void }) {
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
    const win = nativeAuth() ? null : window.open("", "_blank");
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
                {copied ? <><Check className="size-3.5" />Copiado</> : <><CopySimple className="size-3.5" />Copiar</>}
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
                    {showSecret ? <EyeSlash className="size-4" /> : <Eye className="size-4" />}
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
            <Button type="button" variant="ghost" onClick={() => setStep((s) => s - 1)}><CaretLeft className="size-4" />Atrás</Button>
          )}
          <div className="ml-auto flex items-center gap-2">
            <Button type="button" variant="ghost" onClick={onClose}>Cancelar</Button>
            {step < 3 ? (
              <Button type="button" disabled={step === 2 && !clientId.trim()} onClick={() => setStep((s) => s + 1)}>Continuar</Button>
            ) : (
              <Button type="button" disabled={pending || !clientId.trim() || (!connector?.has_client_secret && !clientSecret)} onClick={() => void finish()}>
                {pending ? <SpinnerGap className="size-4 animate-spin" /> : <Plug className="size-4" />}
                Conectar con Google
              </Button>
            )}
          </div>
        </div>
      </div>
    </Modal>
  );
}

function BearerDialog({ connector, onClose }: { connector: ConnectorView; onClose: () => void }) {
  const [token, setToken] = useState("");
  const [show, setShow] = useState(false);
  const save = useSaveConnectorCredentials({ onSuccess: onClose });
  return (
    <Modal title={`Credenciales de ${connector.name}`} onClose={onClose}>
      <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); save.mutate({ id: connector.id, body: { bearer_token: token.trim() } }); }}>
        <Label text="Bearer token">
          <div className="relative">
            <Input type={show ? "text" : "password"} value={token} onChange={(e) => setToken(e.target.value)} placeholder="token" className="pr-10 font-mono text-xs" autoFocus autoComplete="new-password" />
            <button type="button" aria-label={show ? "Ocultar token" : "Mostrar token"} onClick={() => setShow((v) => !v)} className="absolute right-1 top-1/2 grid size-8 -translate-y-1/2 place-items-center text-slate-500 hover:text-slate-900 dark:text-muted dark:hover:text-white">
              {show ? <EyeSlash className="size-4" /> : <Eye className="size-4" />}
            </button>
          </div>
        </Label>
        <p className="text-xs text-slate-500 dark:text-muted">El token se guarda cifrado en este nodo y nunca se muestra de vuelta.</p>
        <ErrorText error={save.error} />
        <div className="flex justify-end gap-2 border-t border-slate-200 pt-3 dark:border-border">
          <Button type="button" variant="ghost" onClick={onClose}>Cancelar</Button>
          <Button disabled={save.isPending || !token.trim()}><ArrowsClockwise className="size-4" />Guardar</Button>
        </div>
      </form>
    </Modal>
  );
}

// In the Android app the authorization runs in the system browser, because
// Google refuses OAuth inside a WebView, and the app relays the loopback
// callback to this node. Elsewhere it runs in a new tab.
const nativeAuth = () => typeof window.DoryAndroid?.connectorAuth === "function";

function openAuth(win: Window | null, url: string) {
  if (nativeAuth() && window.DoryAndroid?.connectorAuth?.(url)) return;
  if (win) win.location.href = url;
  else window.location.href = url;
}

function isLocal(raw: string) {
  try {
    const host = new URL(raw).hostname.replace(/\.$/, "");
    return host === "localhost" || host.endsWith(".localhost") || host === "[::1]" || /^127(?:\.\d{1,3}){3}$/.test(host);
  } catch { return false; }
}

type Candidate = { icon?: string; name: string; url?: string; token?: string; reason?: string };

function parseCandidate([name, value]: [string, unknown]): Candidate {
  const entry = value as Record<string, unknown> | null;
  if (entry?.command) return { name, reason: "stdio · requiere ejecución local" };
  if (!entry || !slugify(name)) return { name, reason: "Entrada incompleta" };
  const raw = entry.serverUrl ?? entry.url;
  if (typeof raw !== "string" || raw.includes("$")) return { name, reason: "Falta una URL fija" };
  let url: URL;
  try { url = new URL(raw); } catch { return { name, reason: "URL no válida" }; }
  if (!/^https?:$/.test(url.protocol) || url.username || url.password || url.search || url.hash) {
    return { name, reason: "Se necesita una URL HTTP sin credenciales ni parámetros" };
  }
  if (entry.type === "sse" || entry.env || entry.oauth || entry.auth || entry.http_headers || entry.bearerToken) {
    return { name, reason: "Requiere configuración manual" };
  }
  const headers = Object.entries(entry.headers ?? {});
  if (!headers.length) return { name, url: url.href };
  const [key, auth] = headers[0];
  const token = typeof auth === "string" && /^Bearer [a-z0-9._~+/-]+=*$/i.test(auth) ? auth.slice(7) : "";
  if (headers.length !== 1 || key.toLowerCase() !== "authorization" || !token) {
    return { name, reason: "Cabeceras no compatibles" };
  }
  if (url.protocol !== "https:" && !isLocal(url.href)) return { name, reason: "El token requiere HTTPS" };
  return { name, url: url.href, token };
}

function ImportModal({ existing, node, onClose }: { existing: ConnectorView[]; node: string; onClose: () => void }) {
  const [rows, setRows] = useState<Candidate[]>([]);
  const [error, setError] = useState<unknown>();
  const [busy, setBusy] = useState(false);
  const [added, setAdded] = useState<string[]>([]);
  const { refetch } = useConnectors();

  async function load(file: File) {
    setRows([]);
    setError(undefined);
    setBusy(true);
    try {
      if (file.size > 1024 * 1024) throw Error();
      const servers = JSON.parse(await file.text())?.mcpServers;
      if (!servers || typeof servers !== "object" || Array.isArray(servers) || !Object.keys(servers).length) throw Error();
      setRows(Object.entries(servers).map(([name, value]) => {
        const entry = value as { icon?: string; icons?: { src?: string }[] };
        const icon = imageSource(entry?.icon) ?? (Array.isArray(entry?.icons)
          ? entry.icons.map(i => imageSource(i?.src)).find(Boolean) : undefined);
        return { ...parseCandidate([name, value]), icon };
      }));
    } catch {
      setError(new Error("Selecciona un JSON de hasta 1 MB con un objeto mcpServers no vacío."));
    } finally { setBusy(false); }
  }

  async function save({ name, url, token, icon }: Candidate, oauth = false) {
    if (!url) return;
    setBusy(true);
    setError(undefined);
    const slug = slugify(name);
    let created = false;
    try {
      const conn = await api.createConnector({
        name, slug, url, auth: token ? "bearer" : oauth ? "oauth" : "none", scope: "both",
        enabled: false, preset: "import-json", icon: icon ?? "plug", oauth: {},
      });
      created = true;
      setAdded(previous => [...previous, slug]);
      if (token) await api.saveConnectorCredentials(conn.id, { bearer_token: token });
    } catch (e) {
      setError(created ? new Error("Conector desactivado. Guarda el token desde Credenciales antes de activarlo.") : e);
    } finally {
      await refetch();
      setBusy(false);
    }
  }

  return (
    <Modal title="Importar servidores MCP" onClose={() => { if (!busy) onClose(); }}>
      <div className="space-y-4 text-sm">
        <p>Archivo JSON con <code>mcpServers</code>.</p>
        <input aria-label="Configuración JSON" type="file" accept=".json" disabled={busy}
          className="w-full rounded-lg border border-dashed border-slate-300 p-4 text-xs dark:border-border"
          onChange={e => { const file = e.target.files?.[0]; if (file) void load(file); }} />
        <p className="text-xs text-slate-500 dark:text-muted">
          El nombre y la URL se replican entre nodos.
          Los tokens se cifran en {node}. Los conectores se importan desactivados.
        </p>
        <ErrorText error={error} />
        {rows.map(row => {
          const slug = slugify(row.name);
          const reason = added.includes(slug) ? "Importado" : existing.some(c => c.slug === slug) ? "Ya existe" : row.reason;
          return (
            <Card key={row.name}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="flex min-w-0 items-center gap-2"><ConnectorLogo provider={slug} icon={row.icon} /><strong className="break-all">{row.name}</strong></span>
                {reason ? <StatusPill tone="slate">{reason}</StatusPill> :
                  <div className="flex flex-wrap gap-2">
                    {!row.token && <Button variant="ghost" disabled={busy} onClick={() => void save(row, true)}>Importar con OAuth</Button>}
                    <Button disabled={busy} onClick={() => void save(row)}>Importar</Button>
                  </div>}
              </div>
              {row.url && <div className="mt-2 break-all text-xs text-slate-500 dark:text-muted">
                {row.url}<br />{isLocal(row.url) ? "Local · " + node : "HTTP remoto"} · {row.token ? "Bearer" : "Sin autenticación"}
              </div>}
            </Card>
          );
        })}
      </div>
    </Modal>
  );
}

type Found = { name: string; slug: string; source: string; icon?: string; url?: string; reason?: string; bearer: boolean };
type Discovery = { items: Found[]; warnings: string[] };
const discoveryPath = (node: string) => `/nodes/${encodeURIComponent(node)}/connector-discovery`;

function DiscoveryModal({ rows, existing, local, warnings, loading, refresh, onClose }: {
  rows: (Found & { node: { id: string; name: string } })[];
  existing: ConnectorView[];
  local?: string;
  warnings: string[];
  loading: boolean;
  refresh: () => void;
  onClose: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [added, setAdded] = useState<ConnectorView[]>([]);
  const [error, setError] = useState<unknown>();
  const { refetch } = useConnectors();
  async function add(row: typeof rows[number], oauth: boolean) {
    setBusy(true);
    setError(undefined);
    try {
      const { source, name, url, bearer } = row;
      const result = await post<ConnectorView>(discoveryPath(row.node.id), { source, name, url, bearer, oauth });
      setAdded(prev => [...prev, result]);
      await refetch();
    } catch (e) { setError(e); }
    finally { setBusy(false); }
  }
  return (
    <Modal wide title="MCPs detectados" onClose={() => { if (!busy) onClose(); }}>
      <div className="flex items-center justify-between gap-2 text-xs text-slate-500 dark:text-muted">
        <span>Se añaden desactivados. La configuración original se conserva.</span>
        <Button variant="ghost" disabled={loading || busy} onClick={refresh}>
          <ArrowsClockwise className={loading ? "size-4 animate-spin" : "size-4"} />Actualizar
        </Button>
      </div>
      {warnings.length > 0 && <Notice>No se pudo leer la configuración de {warnings.join(", ")}.</Notice>}
      <ErrorText error={error} />
      {!loading && !rows.length && <Notice>No se encontraron servidores en los nodos conectados.</Notice>}
      <div className="divide-y divide-slate-100 dark:divide-border">
        {rows.map(row => {
          const owner = row.node.id === "local" ? local : row.node.id;
          const match = [...existing, ...added].find(c => row.url && c.url === row.url && (!isLocal(row.url) || owner === c.owner_node));
          const conflict = [...existing, ...added].some(c => c.slug === row.slug);
          const status = row.reason || (match ? "En el catálogo" : conflict ? "Nombre en uso" : "");
          return (
            <div key={JSON.stringify([row.node.id, row.source, row.name])} className="flex flex-wrap items-center gap-3 py-3">
              <ConnectorLogo provider={row.slug} icon={match?.icon || row.icon} />
              <div className="min-w-0 flex-1 basis-44 text-xs text-slate-500 dark:text-muted">
                <strong className="block break-all text-sm text-slate-900 dark:text-text">{row.name}</strong>
                {row.source} · {row.node.name}{row.bearer && " · Bearer"}
                {row.url && <div className="break-all">{row.url}</div>}
              </div>
              {status ? <StatusPill tone={match ? "green" : "slate"}>{status === "stdio" ? "stdio sin soporte" : status}</StatusPill> :
                <div className="flex gap-2">
                  {!row.bearer && <Button variant="ghost" disabled={busy} onClick={() => void add(row, true)}>Con OAuth</Button>}
                  <Button disabled={busy} onClick={() => void add(row, false)}>Incorporar</Button>
                </div>}
            </div>
          );
        })}
      </div>
    </Modal>
  );
}
