import { authFinished, isLocal, routeViaOwner } from "../lib/connector-routing";
import { EnvIcon } from "../components/env-icon";
import { useQueries } from "@tanstack/react-query";
import { get, post } from "../api/http";
import { api } from "../api/client";
import { useMesh, useNode } from "../api/queries/hooks";
import {
  ArrowsClockwise, ArrowSquareOut, CaretLeft, Check, CheckCircle, CopySimple, DotsThree, Eye, EyeSlash, MagnifyingGlass, Plug, Plus, SpinnerGap,
  WarningCircle,
} from "@phosphor-icons/react";
import { Icon } from "../components/icon";
import { useEffect, useMemo, useState } from "react";
import type { ConnectorView, Preset } from "../api/client";
import type { CatalogEntry, CatalogPackage, CatalogQuery } from "../api/connectors";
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
      {src ? <img alt="" referrerPolicy="no-referrer" onError={() => setFailed(prev => [...prev, src])} src={src} className="size-6 object-contain" /> : <Icon icon={Plug} className="size-5" />}
    </span>
  );
}

type ConnectorNode = { name: string; icon?: string; os?: string };

function NodeBadge({ node }: { node: ConnectorNode }) {
  return (
    <span role="img" aria-label={node.name} title={node.name} tabIndex={0}
      className="inline-grid size-6 shrink-0 place-items-center rounded-md text-slate-600 hover:bg-slate-200 focus-visible:outline dark:text-text-secondary dark:hover:bg-hover">
      <EnvIcon {...node} className="pointer-events-none size-4" />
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
  const [custom, setCustom] = useState<{ connector?: ConnectorView; preset?: Preset }>();
  const [stdioModal, setStdioModal] = useState<{ entry: CatalogEntry; pkg: CatalogPackage }>();
  const [byo, setByo] = useState<{ preset: Preset; connector?: ConnectorView }>();
  const [bearer, setBearer] = useState<ConnectorView>();
  const [menu, setMenu] = useState<{ x: number; y: number; connector: ConnectorView }>();
  const [waiting, setWaiting] = useState<Record<string, { win: Window | null; until: number }>>({});
  const [results, setResults] = useState<Record<string, { ok: boolean; text: string }>>({});
  const [addError, setAddError] = useState<unknown>();

  const create = useCreateConnector({ onError: setAddError });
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

  const clearResult = (id: string) => setResults(prev => {
    if (!prev[id]) return prev;
    const next = { ...prev };
    delete next[id];
    return next;
  });

  useEffect(() => {
    if (!Object.keys(waiting).length) return;
    const timer = window.setInterval(() => {
      const finished = Object.entries(waiting).filter(([id, flow]) => {
        const c = list.data?.find(item => item.id === id);
        return authFinished(flow, c, Date.now());
      });
      if (!finished.length) return;
      setWaiting(current => {
        const next = { ...current };
        for (const [id, flow] of finished) if (next[id] === flow) delete next[id];
        return next;
      });
      void list.refetch();
    }, 750);
    return () => window.clearInterval(timer);
  }, [waiting, list.data, list.refetch]);

  const startConnect = async (c: ConnectorView) => {
    clearResult(c.id);
    if (c.auth === "byo_oauth" && !c.has_client_secret) {
      setByo({ preset: presetOf(c, presets.data?.presets), connector: c });
      return;
    }
    const win = reserveAuthWindow();
    setWaiting(w => ({ ...w, [c.id]: { win, until: Date.now() + 180000 } }));
    try {
      const remote = isLocal(c.url) && c.owner_node && c.owner_node !== self?.node.id;
      if (remote || (!c.enabled && (c.preset === "import-json" || c.preset?.startsWith("discovery:")) && !c.local_auth && (!c.owner_node || c.owner_node === self?.node.id))) {
        await activate(remote ? c.owner_node : "local", c.id, win);
        await list.refetch();
      } else {
        const { auth_url } = await connect.mutateAsync(c.id);
        openAuth(win, auth_url);
      }
    } catch (e) {
      win?.close();
      setWaiting(w => { const next = { ...w }; delete next[c.id]; return next; });
      setResults(r => ({ ...r, [c.id]: { ok: false, text: errMsg(e) } }));
    }
  };

  const runTest = (c: ConnectorView) => {
    test.mutate(c.id, {
      onSuccess: (r) => setResults((prev) => ({ ...prev, [c.id]: { ok: true, text: `${r.count} ${r.count === 1 ? "herramienta disponible" : "herramientas disponibles"}` } })),
      onError: (e) => setResults((prev) => ({ ...prev, [c.id]: { ok: false, text: errMsg(e) } })),
    });
  };

  const openCredentials = (c: ConnectorView) => {
    clearResult(c.id);
    if (c.auth === "byo_oauth") setByo({ preset: presetOf(c, presets.data?.presets), connector: c });
    else setBearer(c);
  };

  const canAuthorize = (c: ConnectorView) => c.auth === "bearer" || !isLocal(c.url) || !c.owner_node || c.owner_node === mesh?.node_id;
  const actionsFor = (c: ConnectorView) => [
    { label: "Probar conexión", run: () => runTest(c) },
    ...(canAuthorize(c) && (c.auth === "byo_oauth" || c.auth === "bearer") ? [{ label: "Configurar credenciales", run: () => openCredentials(c) }] : []),
    ...(c.auth === "oauth" || c.auth === "byo_oauth" ? [{ label: "Desconectar", run: () => disconnect.mutate(c.id), disabled: !c.local_auth }] : []),
    ...(c.url === stdioURL ? [] : [{ label: "Editar", run: () => setCustom({ connector: c }) }]),
    { label: "Eliminar", run: () => { void askConfirm(`¿Eliminar el conector ${c.name}?`, "Eliminar").then((ok) => ok && remove.mutate(c.id)); }, danger: true, separated: true },
  ];

  const { data: mesh } = useMesh({ refetchInterval: 10000 });
  const { data: self } = useNode();
  const nodes = [
    { ...self?.node, id: "local", name: self?.node.name || "Este nodo" },
    ...(mesh?.peers ?? []).filter(p => p.connected && !p.disabled && !p.revoked && !p.incompatible)
      .map(p => ({ ...p.info?.node, id: p.id, name: p.name || p.info?.node?.name || p.id })),
  ];
  const discovery = useQueries({ queries: nodes.map(n => ({
    queryKey: ["connector-discovery", n.id], queryFn: () => get<Discovery>(discoveryPath(n.id)),
    refetchInterval: 60000, retry: false, gcTime: 0,
  })) });
  const detected = discovery.flatMap((q, i) => (q.data?.items ?? []).map(item => ({ ...item, node: nodes[i] })));
  const warnings = discovery.flatMap((q, i) => q.isError ? [nodes[i].name] :
    (q.data?.warnings ?? []).map(source => nodes[i].name + " · " + source));

  return (
    <div className="space-y-3">
      <PageHeader title="Conectores MCP">
        <Button variant="ghost" onClick={() => setImporting(true)}>Importar JSON</Button>
        <Button onClick={() => { setCustom({ preset: presets.data?.presets.find(p => p.slug === "custom") }); }}>
          <Icon icon={Plus} className="size-4" />Añadir por URL
        </Button>
      </PageHeader>

      <div className="flex flex-wrap items-center gap-2 pt-3">
        <h2 className="mr-auto text-base font-semibold">Mis conectores</h2>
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
      </div>

      {importing && <ImportModal existing={all} node={self?.node.name ?? "este nodo"} onClose={() => setImporting(false)} />}
      <ErrorText error={list.error ?? presets.error} />

      {shown.length > 0 && (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {shown.map((c) => (
            <ConnectorCard
              key={c.id}
              connector={c}
              mesh={mesh} self={self?.node}
              waiting={!!waiting[c.id]}
              result={results[c.id]}
              disabled={enable.isPending || update.isPending}
              onConnect={() => void startConnect(c)}
              onCredentials={() => openCredentials(c)}
              onToggle={() => { clearResult(c.id); enable.mutate({ id: c.id, enabled: !c.enabled }); }}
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

      <DiscoverySection onImport={() => setImporting(true)} rows={detected} existing={all} local={mesh?.node_id ?? self?.node.id}
        warnings={warnings} loading={discovery.some(q => q.isFetching)}
        refresh={() => discovery.forEach(q => void q.refetch())} />

      <CatalogSection
        existing={all}
        creating={create.isPending}
        addError={addError ?? create.error}
        onAdd={(entry, preferStdio) => {
          setAddError(undefined);
          const remote = entry.remotes?.[0];
          const pkg = entry.packages?.[0];
          if (preferStdio && pkg) {
            setStdioModal({ entry, pkg });
            return;
          }
          if (remote) {
            const asPreset: Preset = {
              slug: entry.slug,
              name: entry.name,
              icon: entry.icon ?? "",
              description: entry.description ?? "",
              url: remote.url,
              scope: remote.scope ?? "both",
              auth: remote.auth,
              oauth: remote.oauth ?? {},
            };
            if (remote.auth === "byo_oauth") {
              setByo({ preset: asPreset });
            } else if (entry.source === "builtin") {
              create.mutate({
                slug: entry.slug,
                name: entry.name,
                icon: entry.icon ?? "",
                url: remote.url,
                scope: remote.scope ?? "both",
                enabled: true,
                auth: remote.auth,
                preset: entry.slug,
                oauth: remote.oauth ?? {},
              });
            } else {
              setCustom({ preset: asPreset });
            }
            return;
          }
          if (pkg) {
            setStdioModal({ entry, pkg });
          }
        }}
      />

      {stdioModal && (
        <StdioCatalogModal
          entry={stdioModal.entry}
          pkg={stdioModal.pkg}
          node={self?.node.name ?? "este nodo"}
          onClose={() => setStdioModal(undefined)}
        />
      )}

      {custom && (
        <ConnectorForm nodes={nodes} connector={custom.connector} preset={custom.preset} onClose={() => setCustom(undefined)} />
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
  mesh?: import("../api/mesh").Mesh; self?: ConnectorNode & { id: string };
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
  const remote = routeViaOwner(c, mesh?.node_id ?? self?.id);
  const peer = mesh?.peers?.find(p => p.id === c.owner_node);
  const offline = remote && peer && (!peer.connected || peer.disabled || peer.revoked || peer.incompatible);
  const status = c.enabled && offline ? { label: "Nodo desconectado", tone: "amber" as const, title: peer.name } : statusOf(c);
  const route = remote
    ? { ...peer?.info?.node, name: peer?.name || peer?.info?.node?.name || c.owner_node.slice(0, 8) }
    : self ?? { name: "Este nodo" };
  const canAuthorize = !(local && remote && (offline || c.auth === "byo_oauth"));
  const needsConnect = canAuthorize && (c.auth === "oauth" || c.auth === "byo_oauth") && (!c.connected || (!local && !c.local_auth));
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
                {status.tone === "green" && <Icon icon={Check} aria-hidden="true" className="mr-1 inline size-3" />}
                {status.label}
              </StatusPill>
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-500 dark:text-muted">
            <span>{c.preset?.startsWith("discovery:") ? c.preset.slice(10) : c.preset === "import-json" ? "JSON" : c.preset && c.preset !== "custom" ? "Plantilla" : "Manual"}</span>
            <span>{AUTH_LABELS[c.auth] ?? c.auth}</span>
            {c.connected && !offline && <span>{c.tool_count} herramientas</span>}
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-slate-50 px-3 py-1 text-xs dark:bg-raised">
            <span>{c.url === stdioURL ? "stdio" : local ? "HTTP local" : "HTTP remoto"}</span>
            <span className="inline-flex items-center gap-1 font-medium">{remote ? "Vía malla" : "Directo"}<NodeBadge node={route} /></span>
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
                <span className="flex items-center gap-1 text-xs text-amber-600 dark:text-amber-400"><Icon icon={SpinnerGap} className="size-3.5 animate-spin" />Esperando autorización…</span>
              ) : canAuthorize && c.auth === "bearer" && !c.local_auth && !c.connected ? (
                <Button variant="ghost" className="px-2 py-1 text-xs" onClick={onCredentials}>Credenciales</Button>
              ) : needsConnect ? (
                <Button className="px-2.5 py-1 text-xs" onClick={onConnect}>{remote && !local ? "Autorizar aquí" : "Conectar"}</Button>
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
                <Icon icon={DotsThree} className="size-5" />
              </button>
            </div>
          </div>

          {result && (
            <p className={`flex items-start gap-1 text-xs ${result.ok ? "text-emerald-600 dark:text-emerald-400" : "text-red-600 dark:text-red-400"}`}>
              {result.ok ? <Icon icon={CheckCircle} className="mt-0.5 size-3.5 shrink-0" /> : <Icon icon={WarningCircle} className="mt-0.5 size-3.5 shrink-0" />}
              <span className="min-w-0 break-words">{result.text}</span>
            </p>
          )}
        </div>
      </div>
    </Card>
  );
}

function ConnectorForm({ nodes, connector, preset, onClose }: { nodes: (ConnectorNode & { id: string })[]; connector?: ConnectorView; preset?: Preset; onClose: () => void }) {
  const editing = !!connector;
  const [target, setTarget] = useState("local");
  const [remoteError, setRemoteError] = useState<unknown>();
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState(connector?.name ?? (preset?.slug !== "custom" ? preset?.name ?? "" : ""));
  const [slug, setSlug] = useState(connector?.slug ?? (preset?.slug !== "custom" ? preset?.slug ?? "" : ""));
  const [slugTouched, setSlugTouched] = useState(editing || (!!preset?.slug && preset.slug !== "custom"));
  const [url, setUrl] = useState(connector?.url ?? preset?.url ?? "");
  const [scope, setScope] = useState(connector?.scope ?? preset?.scope ?? "both");
  const [auth, setAuth] = useState(connector?.auth ?? preset?.auth ?? "none");
  const [authServer, setAuthServer] = useState(connector?.oauth.auth_server ?? "");
  const [scopes, setScopes] = useState((connector?.oauth.scopes ?? []).join(", "));
  const create = useCreateConnector({ onSuccess: onClose });
  const update = useUpdateConnector({ onSuccess: onClose });
  const pending = creating || create.isPending || update.isPending;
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
    const body = { slug: finalSlug, name, icon: preset?.icon ?? "plug", url, scope, enabled: true, auth, preset: preset?.slug && preset.slug !== "custom" ? preset.slug : "", oauth };
    if (isLocal(url) && target !== "local") {
      if (!nodes.some(n => n.id === target)) {
        setRemoteError(new Error("El nodo seleccionado ya no está conectado."));
        return;
      }
      if (auth === "byo_oauth") {
        setRemoteError(new Error("Configura las credenciales propias en el nodo del servidor."));
        return;
      }
      setCreating(true);
      setRemoteError(undefined);
      void post(`/nodes/${encodeURIComponent(target)}/connectors`, body)
        .then(onClose).catch(setRemoteError).finally(() => setCreating(false));
    } else create.mutate(body);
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
        {!editing && isLocal(url) && (
          <Label text="Nodo donde se ejecuta el servidor">
            <Select value={target} onChange={setTarget} options={nodes.map(n => ({ value: n.id, label: n.name, icon: <EnvIcon {...n} /> }))} />
          </Label>
        )}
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
        <ErrorText error={remoteError ?? create.error ?? update.error} />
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

function BearerDialog({ connector, onClose }: { connector: ConnectorView; onClose: () => void }) {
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

// In the Android app the authorization runs in the system browser, because
// Google refuses OAuth inside a WebView, and the app relays the loopback
// callback to this node. Elsewhere it runs in a new tab.
const nativeAuth = () => typeof window.DoryAndroid?.connectorAuth === "function";

function reserveAuthWindow() {
  if (nativeAuth()) return null;
  const win = window.open("", "_blank");
  if (win) {
    win.opener = null;
    win.document.title = "Dory";
    win.document.body.textContent = "Conectando…";
  }
  return win;
}

function openAuth(win: Window | null, url: string) {
  if (nativeAuth() && window.DoryAndroid?.connectorAuth?.(url)) return;
  if (!win) throw new Error("Permite las ventanas emergentes para autorizar el conector.");
  if (!win.closed) win.location.replace(url);
}

const stdioURL = "stdio://localhost";
type Stdio = { command: string; args?: string[]; env?: Record<string, string> };
type Candidate = { stdio?: Stdio; icon?: string; name: string; url?: string; token?: string; reason?: string };

function parseCandidate([name, value]: [string, unknown]): Candidate {
  const entry = value as Record<string, unknown> | null;
  if (entry && "command" in entry) {
    const { command, args, env } = entry;
    if (!slugify(name) || typeof command !== "string" || !command.trim() ||
        (args !== undefined && (!Array.isArray(args) || args.some(a => typeof a !== "string"))) ||
        (env !== undefined && (!env || typeof env !== "object" || Array.isArray(env) ||
          Object.values(env).some(v => typeof v !== "string")))) {
      return { name, reason: "Revisa command, args y env" };
    }
    return { name, url: stdioURL, stdio: { command, args, env } as Stdio };
  }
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

  const [source, setSource] = useState("");
  async function load(input: File | string) {
    setRows([]);
    setError(undefined);
    setBusy(true);
    try {
      const file = typeof input === "string" ? new Blob([input]) : input;
      if (file.size > 1024 * 1024) {
        setSource("");
        throw Error();
      }
      const text = typeof input === "string" ? input : await input.text();
      setSource(text);
      if (!text.trim()) return;
      const servers = JSON.parse(text)?.mcpServers;
      if (!servers || typeof servers !== "object" || Array.isArray(servers) || !Object.keys(servers).length) throw Error();
      setRows(Object.entries(servers).map(([name, value]) => {
        const entry = value as { icon?: string; icons?: { src?: string }[] };
        const icon = imageSource(entry?.icon) ?? (Array.isArray(entry?.icons)
          ? entry.icons.map(i => imageSource(i?.src)).find(Boolean) : undefined);
        return { ...parseCandidate([name, value]), icon };
      }));
    } catch {
      setError(new Error("Introduce un JSON de hasta 1 MB con un objeto mcpServers no vacío."));
    } finally { setBusy(false); }
  }

  async function save({ name, url, token, icon, stdio }: Candidate) {
    if (!url) return;
    setBusy(true);
    setError(undefined);
    const slug = slugify(name);
    if (stdio && !await askConfirm(
      `¿Autorizar la ejecución de ${JSON.stringify([stdio.command, ...(stdio.args ?? [])])} en ${node}? El proceso tendrá acceso a tus archivos y podrá volver a iniciarse cuando se use el conector. Autoriza solo configuraciones de confianza.`,
      "Autorizar y conectar")) {
      setBusy(false);
      return;
    }
    const win = token || stdio ? null : reserveAuthWindow();
    let savingToken = false;
    try {
      const conn = await api.createConnector({
        ...(stdio && { stdio, authorize_stdio: true }),
        name, slug, url, auth: token ? "bearer" : "none", scope: "both",
        enabled: false, preset: "import-json", icon: icon ?? "plug", oauth: {},
      });
      savingToken = !!token;
      if (token) await api.saveConnectorCredentials(conn.id, { bearer_token: token });
      savingToken = false;
      await activate("local", conn.id, win);
      setAdded(previous => [...previous, slug]);
    } catch (e) {
      win?.close();
      setError(savingToken ? new Error("Conector desactivado. Guarda el token desde Credenciales antes de activarlo.") : e);
    } finally {
      await refetch();
      setBusy(false);
    }
  }

  return (
    <Modal title="Importar servidores MCP" onClose={() => { if (!busy) onClose(); }}>
      <div className="space-y-4 text-sm">
        <div className="space-y-2" onDragOver={e => e.preventDefault()} onDrop={e => {
          if (!e.dataTransfer.files.length) return;
          e.preventDefault();
          if (!busy) void load(e.dataTransfer.files[0]);
        }}>
          <label htmlFor="mcp-json">Pega o escribe la configuración JSON</label>
          <textarea id="mcp-json" spellCheck={false} autoComplete="off" disabled={busy}
            className="block w-full rounded-lg border border-slate-300 bg-transparent p-3 font-mono text-xs dark:border-border"
            rows={7} placeholder={'{"mcpServers": {}}'} value={source} onChange={e => void load(e.target.value)} />
          <label className="block cursor-pointer rounded-lg border border-dashed border-slate-300 p-4 text-center text-xs focus-within:ring-2 dark:border-border">
            Arrastra un JSON aquí o <span className="underline">selecciona un archivo</span> · hasta 1 MB
            <input aria-label="Configuración JSON" type="file" accept=".json" disabled={busy} className="sr-only"
              onChange={e => { const file = e.target.files?.[0]; e.target.value = ""; if (file) void load(file); }} />
          </label>
        </div>
        <p className="text-xs text-slate-500 dark:text-muted">
          Revisa y conecta cada servidor por separado. Los comandos, argumentos, variables y tokens se cifran en {node}.
        </p>
        <ErrorText error={error} />
        {rows.map(row => {
          const slug = slugify(row.name);
          const reason = added.includes(slug) ? "En el catálogo" : existing.some(c => c.slug === slug) ? "Ya existe" : row.reason;
          return (
            <Card key={row.name}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="flex min-w-0 items-center gap-2"><ConnectorLogo provider={slug} icon={row.icon} /><strong className="break-all">{row.name}</strong></span>
                {reason ? <StatusPill tone="slate">{reason}</StatusPill> :
                  <ConnectAction busy={busy} onConnect={() => save(row)} />}
              </div>
              {row.url && <div className="mt-2 break-all text-xs text-slate-500 dark:text-muted">
                {row.stdio ? "stdio · " + row.stdio.command : row.url}<br />{isLocal(row.url) ? "Local · " + node : "HTTP remoto"}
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

function DiscoverySection({ onImport, rows, existing, local, warnings, loading, refresh }: {
  rows: (Found & { node: ConnectorNode & { id: string } })[];
  existing: ConnectorView[];
  local?: string;
  warnings: string[];
  loading: boolean;
  refresh: () => void;
  onImport: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [added, setAdded] = useState<ConnectorView[]>([]);
  useEffect(() => {
    setAdded(prev => prev.some(a => existing.some(c => c.id === a.id))
      ? prev.filter(a => !existing.some(c => c.id === a.id)) : prev);
  }, [existing]);
  const [error, setError] = useState<unknown>();
  const { refetch } = useConnectors();
  async function add(row: typeof rows[number]) {
    setBusy(true);
    setError(undefined);
    const win = row.bearer ? null : reserveAuthWindow();
    try {
      const { source, name, url, bearer } = row;
      // OAuth redirects to loopback. Keep uncredentialed cloud sessions on
      // this node, even when another node discovered the public endpoint.
      const here = row.node.id !== "local" && url && !isLocal(url) && !bearer;
      const result = here
        ? await api.createConnector({ name, slug: row.slug, url, auth: "none", scope: "both",
            enabled: false, preset: "discovery:" + source, icon: row.icon ?? "plug", oauth: {} })
        : await post<ConnectorView>(discoveryPath(row.node.id), { source, name, url, bearer });
      try { await activate(here ? "local" : row.node.id, result.id, win); }
      finally { setAdded(prev => [...prev, result]); }
    } catch (e) { win?.close(); setError(e); }
    finally { await refetch(); setBusy(false); }
  }
  const catalog = [...existing, ...added.filter(item => !existing.some(c => c.id === item.id))];
  const available = rows.filter(row => {
    const owner = row.node.id === "local" ? local : row.node.id;
    return !catalog.some(c => row.url && c.url === row.url && (!isLocal(row.url) || owner === c.owner_node));
  });
  return (
    <section className="space-y-3 pt-4">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-base font-semibold">Detectados en tus arneses</h2>
        <button type="button" aria-label="Actualizar detección" title="Actualizar detección" className={iconButton} disabled={loading || busy} onClick={refresh}>
          <Icon icon={ArrowsClockwise} className={loading ? "size-4 animate-spin" : "size-4"} />
        </button>
      </div>
      {warnings.length > 0 && <Notice>No se pudo leer la configuración de {warnings.join(", ")}.</Notice>}
      <ErrorText error={error} />
      {!loading && !available.length && !warnings.length && <Notice>No hay conectores nuevos.</Notice>}
      {available.length > 0 && (
        <div className="divide-y divide-slate-100 rounded-xl border border-slate-200 bg-white px-4 dark:divide-border dark:border-border dark:bg-surface">
          {available.map(row => {
            const status = row.reason || (catalog.some(c => c.slug === row.slug) ? "Nombre en uso" : "");
            return (
              <div key={JSON.stringify([row.node.id, row.source, row.name, row.url])} className="flex flex-wrap items-center gap-3 py-3">
                <ConnectorLogo provider={row.slug} icon={row.icon} />
                <div className="min-w-0 flex-1 basis-36">
                  <strong className="block truncate text-sm">{row.name}</strong>
                  {row.url && <div className="truncate text-xs text-slate-500 dark:text-muted" title={row.url}>{shortUrl(row.url)}</div>}
                </div>
                <div className="flex w-36 items-center gap-1.5 text-xs">
                  <span className="block font-medium text-slate-700 dark:text-text-secondary">{row.source}</span>
                  <NodeBadge node={row.node} />
                </div>
                <div className="flex sm:w-36 sm:justify-end">
                  {status === "stdio" ? <Button type="button" disabled={busy} onClick={onImport}>Importar</Button> :
                    status ? <StatusPill tone="slate">{status}</StatusPill> :
                    <ConnectAction busy={busy} onConnect={() => add(row)} />}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}

async function activate(node: string, id: string, win: Window | null) {
  const { auth_url } = await post<{ auth_url?: string }>(
    `/nodes/${encodeURIComponent(node)}/connectors/${encodeURIComponent(id)}/activate`,
  );
  if (!auth_url) { win?.close(); return; }
  openAuth(win, auth_url);
}

function ConnectAction({ busy, onConnect }: { busy: boolean; onConnect: () => Promise<void> }) {
  const [pending, setPending] = useState(false);
  return (
    <Button type="button" disabled={busy || pending} onClick={async () => {
      setPending(true);
      try { await onConnect(); } finally { setPending(false); }
    }}>
      {pending && <Icon icon={SpinnerGap} className="size-4 animate-spin" />}
      {pending ? "Conectando…" : "Conectar"}
    </Button>
  );
}


const TRANSPORT_FILTERS: { value: NonNullable<CatalogQuery["transport"]>; label: string }[] = [
  { value: "all", label: "Todos" },
  { value: "http", label: "HTTP remoto" },
  { value: "stdio", label: "Local (stdio)" },
];

const AUTH_FILTERS: { value: NonNullable<CatalogQuery["auth"]>; label: string }[] = [
  { value: "all", label: "Cualquier auth" },
  { value: "oauth", label: "OAuth 2.1" },
  { value: "byo_oauth", label: "Credenciales propias" },
  { value: "bearer", label: "Bearer" },
  { value: "none", label: "Sin auth / stdio" },
];

function CatalogSection({ existing, creating, addError, onAdd }: {
  existing: ConnectorView[];
  creating: boolean;
  addError: unknown;
  onAdd: (entry: CatalogEntry, preferStdio: boolean) => void;
}) {
  const [tab, setTab] = useState<"verified" | "all">("verified");
  const [searchInput, setSearchInput] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [transport, setTransport] = useState<NonNullable<CatalogQuery["transport"]>>("all");
  const [auth, setAuth] = useState<NonNullable<CatalogQuery["auth"]>>("all");
  const [items, setItems] = useState<CatalogEntry[]>([]);
  const [nextCursor, setNextCursor] = useState<string | undefined>();
  const [unavailable, setUnavailable] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadError, setLoadError] = useState<unknown>();
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedQuery(searchInput.trim()), 300);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setLoadError(undefined);
    void api.getConnectorCatalog({ q: debouncedQuery, transport, auth, verified: tab === "verified", limit: 24 })
      .then((res) => {
        if (cancelled) return;
        setItems(res.items ?? []);
        setNextCursor(res.next_cursor || undefined);
        setUnavailable(!!res.registry_unavailable);
      })
      .catch((err) => {
        if (!cancelled) setLoadError(err);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => { cancelled = true; };
  }, [debouncedQuery, transport, auth, tab, reloadKey]);

  const loadMore = async () => {
    if (!nextCursor || loadingMore) return;
    setLoadingMore(true);
    setLoadError(undefined);
    try {
      const res = await api.getConnectorCatalog({ q: debouncedQuery, transport, auth, verified: tab === "verified", cursor: nextCursor, limit: 24 });
      setItems((prev) => {
        const seen = new Set(prev.map((p) => p.id));
        const extra = (res.items ?? []).filter((it) => !seen.has(it.id));
        return [...prev, ...extra];
      });
      setNextCursor(res.next_cursor || undefined);
      setUnavailable(!!res.registry_unavailable);
    } catch (err) {
      setLoadError(err);
    } finally {
      setLoadingMore(false);
    }
  };

  const isAdded = (entry: CatalogEntry) => existing.some((c) => {
    if (c.slug === entry.slug || c.preset === entry.slug) return true;
    const urls = (entry.remotes ?? []).map((r) => r.url.replace(/\/$/, "").toLowerCase());
    return urls.includes(c.url.replace(/\/$/, "").toLowerCase());
  });

  return (
    <section className="space-y-3 pt-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-base font-semibold">Catálogo de conectores</h2>
          <p className="text-xs text-slate-500 dark:text-muted">
            {tab === "verified"
              ? "Servicios oficiales y servidores con dominio verificado en el registro MCP."
              : "Registro oficial completo de MCP, incluyendo servidores comunitarios y paquetes locales stdio."}
          </p>
        </div>
        <div className="inline-flex rounded-lg border border-slate-200 p-0.5 dark:border-border-strong">
          {([
            { id: "verified", label: "Verificados" },
            { id: "all", label: "Registro completo" },
          ] as const).map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setTab(t.id)}
              className={`rounded-md px-3 py-1 text-xs font-medium transition-colors ${
                tab === t.id
                  ? "bg-slate-900 text-white dark:bg-accent-subtle dark:text-accent-text"
                  : "text-slate-600 hover:bg-slate-100 dark:text-text-secondary dark:hover:bg-raised"
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>
      </div>

      <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
        <div className="relative flex-1">
          <Icon icon={MagnifyingGlass} className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-slate-400" />
          <Input
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            placeholder="Buscar en el catálogo MCP (Notion, Linear, GitHub, Postgres, Slack…)"
            className="pl-9"
          />
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {TRANSPORT_FILTERS.map((f) => (
            <button
              key={f.value}
              type="button"
              onClick={() => setTransport(f.value)}
              className={`rounded-full border px-3 py-1 text-xs font-medium transition-colors ${
                transport === f.value
                  ? "border-slate-900 bg-slate-900 text-white dark:border-accent-border dark:bg-accent-subtle dark:text-accent-text"
                  : "border-slate-200 bg-white text-slate-600 hover:border-slate-300 hover:text-slate-900 dark:border-border-strong dark:bg-canvas dark:text-text-secondary dark:hover:bg-raised dark:hover:text-text"
              }`}
            >
              {f.label}
            </button>
          ))}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        {AUTH_FILTERS.map((f) => (
          <button
            key={f.value}
            type="button"
            onClick={() => setAuth(f.value)}
            className={`rounded-full border px-2.5 py-0.5 text-[0.6875rem] font-medium transition-colors ${
              auth === f.value
                ? "border-slate-900 bg-slate-900 text-white dark:border-accent-border dark:bg-accent-subtle dark:text-accent-text"
                : "border-slate-200 bg-white text-slate-600 hover:border-slate-300 hover:text-slate-900 dark:border-border-strong dark:bg-canvas dark:text-text-secondary dark:hover:bg-raised dark:hover:text-text"
            }`}
          >
            {f.label}
          </button>
        ))}
      </div>

      {unavailable && (
        <Notice>
          No se pudo consultar el registro oficial de MCP en este momento. Mostrando los conectores integrados disponibles.{" "}
          <button type="button" className="underline" onClick={() => setReloadKey((k) => k + 1)}>Reintentar</button>
        </Notice>
      )}
      <ErrorText error={loadError ?? addError} />

      {loading ? (
        <div className="flex items-center gap-2 py-6 text-sm text-slate-500 dark:text-muted">
          <Icon icon={SpinnerGap} className="size-4 animate-spin" />
          Cargando catálogo…
        </div>
      ) : items.length === 0 ? (
        <Notice>
          No se encontraron conectores para esta búsqueda o filtro.
          {tab === "verified" && (
            <>
              {" "}
              <button type="button" className="underline" onClick={() => setTab("all")}>
                Buscar en el registro completo
              </button>
            </>
          )}
        </Notice>
      ) : (
        <>
          <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
            {items.map((entry) => {
              const added = isAdded(entry);
              const hasRemote = (entry.remotes?.length ?? 0) > 0;
              const hasPkg = (entry.packages?.length ?? 0) > 0;
              const primaryAuth = entry.remotes?.[0]?.auth;
              const link = entry.website_url || entry.repository_url;
              return (
                <div
                  key={entry.id}
                  className="flex flex-col gap-2.5 rounded-xl border border-slate-200 bg-white p-3.5 dark:border-border dark:bg-surface"
                >
                  <div className="flex items-start gap-3">
                    <ConnectorLogo provider={entry.source === "builtin" ? entry.slug : ""} icon={entry.icon} />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <p className="truncate text-sm font-semibold">{entry.name}</p>
                        {link && (
                          <a
                            href={link}
                            target="_blank"
                            rel="noreferrer"
                            title="Abrir documentación"
                            className="shrink-0 text-slate-400 hover:text-slate-700 dark:hover:text-text"
                          >
                            <Icon icon={ArrowSquareOut} className="size-3.5" />
                          </a>
                        )}
                      </div>
                      {entry.source === "registry" && (
                        <p className="truncate font-mono text-[0.6875rem] text-slate-400 dark:text-muted">{entry.id}</p>
                      )}
                    </div>
                  </div>

                  {entry.description && (
                    <p className="line-clamp-2 text-xs text-slate-600 dark:text-text-secondary">{entry.description}</p>
                  )}

                  <div className="mt-auto flex flex-wrap items-center gap-1.5 pt-1">
                    {entry.verified && (
                      <span className="inline-flex items-center gap-0.5 rounded bg-emerald-50 px-1.5 py-0.5 text-[0.6875rem] font-medium text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300">
                        <Icon icon={Check} className="size-3" />Verificado
                      </span>
                    )}
                    {hasRemote && (
                      <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[0.6875rem] font-medium text-slate-600 dark:bg-raised dark:text-text-secondary">
                        HTTP
                      </span>
                    )}
                    {hasPkg && (
                      <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[0.6875rem] font-medium text-slate-600 dark:bg-raised dark:text-text-secondary">
                        stdio ({entry.packages?.[0]?.command})
                      </span>
                    )}
                    {primaryAuth && (
                      <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[0.6875rem] text-slate-600 dark:bg-raised dark:text-text-secondary">
                        {AUTH_LABELS[primaryAuth] ?? primaryAuth}
                      </span>
                    )}

                    <div className="ml-auto flex items-center gap-1">
                      {added ? (
                        <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-600 dark:text-emerald-400">
                          <Icon icon={Check} className="size-3.5" />Añadido
                        </span>
                      ) : (
                        <>
                          {hasRemote && hasPkg && transport === "all" && (
                            <Button
                              type="button"
                              variant="ghost"
                              disabled={creating}
                              className="px-2 py-1 text-xs"
                              onClick={() => onAdd(entry, true)}
                            >
                              stdio
                            </Button>
                          )}
                          <Button
                            type="button"
                            disabled={creating}
                            className="px-2.5 py-1 text-xs"
                            onClick={() => onAdd(entry, transport === "stdio" || !hasRemote)}
                          >
                            <Icon icon={Plus} className="size-3.5" />Añadir
                          </Button>
                        </>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>

          {nextCursor && (
            <div className="flex justify-center pt-2">
              <Button type="button" variant="ghost" disabled={loadingMore} onClick={() => void loadMore()}>
                {loadingMore && <Icon icon={SpinnerGap} className="size-4 animate-spin" />}
                {loadingMore ? "Cargando…" : "Cargar más"}
              </Button>
            </div>
          )}
        </>
      )}
    </section>
  );
}

function StdioCatalogModal({ entry, pkg, node, onClose }: {
  entry: CatalogEntry;
  pkg: CatalogPackage;
  node: string;
  onClose: () => void;
}) {
  const [name, setName] = useState(entry.name);
  const [slug, setSlug] = useState(entry.slug);
  const [scope, setScope] = useState<"chat" | "code" | "both">("both");
  const [envValues, setEnvValues] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  const { refetch } = useConnectors();

  const missingRequired = (pkg.env_vars ?? []).some((ev) => ev.is_required && !(envValues[ev.name] ?? "").trim());
  const commandPreview = [pkg.command, ...(pkg.args ?? [])].join(" ");

  const authorize = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(undefined);
    try {
      const env: Record<string, string> = {};
      for (const [k, v] of Object.entries(envValues)) {
        if (v.trim()) env[k] = v.trim();
      }
      const created = await post<ConnectorView>("/connectors", {
        slug: slugify(slug || name),
        name: name.trim(),
        icon: entry.icon ?? "",
        url: stdioURL,
        scope,
        enabled: false,
        auth: "none",
        preset: "catalog",
        stdio: {
          command: pkg.command,
          args: pkg.args ?? [],
          ...(Object.keys(env).length > 0 ? { env } : {}),
        },
        authorize_stdio: true,
      });
      await api.setConnectorEnabled(created.id, true);
      await refetch();
      onClose();
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title={`Autorizar ${entry.name} (stdio)`} onClose={onClose}>
      <form className="space-y-3" onSubmit={(e) => void authorize(e)}>
        <p className="text-xs text-slate-600 dark:text-text-secondary">
          Este conector se ejecutará como proceso local en <strong>{node}</strong> con los permisos de tu usuario. El comando y las variables se guardan cifrados solo en la bóveda local de este nodo (ADR-064).
        </p>

        <div className="rounded-lg border border-slate-200 bg-slate-50 p-2.5 font-mono text-xs dark:border-border-strong dark:bg-canvas">
          {commandPreview}
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          <Label text="Nombre"><Input value={name} onChange={(e) => setName(e.target.value)} /></Label>
          <Label text="Identificador (slug)"><Input value={slug} onChange={(e) => setSlug(slugify(e.target.value))} className="font-mono" /></Label>
        </div>

        {(pkg.env_vars?.length ?? 0) > 0 && (
          <div className="space-y-2">
            <span className="text-xs font-semibold text-slate-700 dark:text-text">Variables de entorno</span>
            {pkg.env_vars!.map((ev) => (
              <Label key={ev.name} text={`${ev.name}${ev.is_required ? " *" : ""}`}>
                <Input
                  type={ev.is_secret ? "password" : "text"}
                  value={envValues[ev.name] ?? ""}
                  onChange={(e) => setEnvValues((prev) => ({ ...prev, [ev.name]: e.target.value }))}
                  placeholder={ev.description || ev.name}
                  className="font-mono text-xs"
                  autoComplete="new-password"
                />
              </Label>
            ))}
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

        <ErrorText error={error} />
        <div className="flex justify-end gap-2 border-t border-slate-200 pt-3 dark:border-border">
          <Button type="button" variant="ghost" onClick={onClose}>Cancelar</Button>
          <Button disabled={busy || !name.trim() || !slugify(slug || name) || missingRequired}>
            {busy && <Icon icon={SpinnerGap} className="size-4 animate-spin" />}
            Autorizar y añadir
          </Button>
        </div>
      </form>
    </Modal>
  );
}
