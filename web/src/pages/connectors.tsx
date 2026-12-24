import { MagnifyingGlass, Plus, X } from "@phosphor-icons/react";
import { useEffect, useRef, useState } from "react";
import { api, type ConnectorView, type Preset } from "../api/client";
import type { CatalogEntry } from "../api/connectors";
import {
  useConnectConnector, useConnectorPresets, useConnectors, useCreateConnector, useDeleteConnector,
  useDisconnectConnector, useSetConnectorEnabled, useTestConnector, useUpdateConnector,
} from "../api/queries/connectors";
import { useMesh, useNode } from "../api/queries/hooks";
import { askConfirm } from "../components/confirm";
import { ContextMenu } from "../components/context-menu";
import { Icon } from "../components/icon";
import { Button, ErrorText, Input, PageHeader, errMsg } from "../components/ui";
import { AddDialog, type AddRequest } from "../features/connectors/add-panel";
import { CatalogSection, type EntryState } from "../features/connectors/catalog";
import { BearerDialog, ByoWizard } from "../features/connectors/credentials";
import { ConnectorForm, StdioForm, type Created } from "../features/connectors/forms";
import { ImportModal } from "../features/connectors/import-modal";
import { MyConnectors } from "../features/connectors/my-connectors";
import { AuthLinkError, activate, describe, openAuth, reserveAuthWindow, type NodeRow, type Result } from "../features/connectors/shared";
import { matches, stdioURL } from "../lib/connector-import";
import { authFinished, isLocal } from "../lib/connector-routing";

// Dialog is the one open dialog of the page.
type Dialog =
  | { kind: "add" }
  | { kind: "http"; connector?: ConnectorView; preset?: Preset; url?: string }
  | { kind: "stdio"; entry?: CatalogEntry; command?: string; name?: string; hint?: string }
  | { kind: "import"; source?: string | File; hint?: string }
  | { kind: "byo"; preset: Preset; connector?: ConnectorView }
  | { kind: "bearer"; connector: ConnectorView };

function presetOf(c: ConnectorView, presets: Preset[] | undefined): Preset {
  return presets?.find((p) => p.slug === c.preset) ?? {
    slug: c.slug, name: c.name, icon: c.icon, url: c.url, scope: c.scope, auth: c.auth, oauth: c.oauth,
  };
}

const sameURL = (a: string, b: string) => a.replace(/\/$/, "").toLowerCase() === b.replace(/\/$/, "").toLowerCase();

// Connectors manages the MCP servers of Dory: one login serves every agent,
// with a scope (Chat, Código or both) and a per-node state. The connectors,
// the ways to add one, the detected servers and the catalog share one page
// and one search.
export function Connectors() {
  const list = useConnectors({ refetchInterval: 30000 });
  const presets = useConnectorPresets();
  const { data: mesh } = useMesh({ refetchInterval: 10000 });
  const { data: node } = useNode();
  const self = node?.node;
  const nodeName = self?.name ?? "este nodo";

  const [search, setSearch] = useState("");
  const [catalogQuery, setCatalogQuery] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const [dialog, setDialog] = useState<Dialog>();
  const [menu, setMenu] = useState<{ x: number; y: number; connector: ConnectorView }>();
  const [waiting, setWaiting] = useState<Record<string, { win: Window | null; until: number }>>({});
  const [results, setResults] = useState<Record<string, Result>>({});

  const create = useCreateConnector();
  const update = useUpdateConnector();
  const enable = useSetConnectorEnabled();
  const remove = useDeleteConnector();
  const disconnect = useDisconnectConnector();
  const connect = useConnectConnector();
  const test = useTestConnector();

  const all = list.data ?? [];
  const nodes: NodeRow[] = [
    { ...self, id: "local", name: self?.name || "Este nodo" },
    ...(mesh?.peers ?? []).filter(p => p.connected && !p.disabled && !p.revoked && !p.incompatible)
      .map(p => ({ ...p.info?.node, id: p.id, name: p.name || p.info?.node?.name || p.id })),
  ];

  // Lists on screen filter at once; the catalog waits for a pause in typing.
  const query = search.trim();
  const mine = all.filter(c => matches(query, c.name, c.slug, c.url === stdioURL ? "stdio local" : c.url));
  useEffect(() => {
    const timer = window.setTimeout(() => setCatalogQuery(query), query ? 300 : 0);
    return () => window.clearTimeout(timer);
  }, [query]);

  const setResult = (id: string, result?: Result) => setResults(({ [id]: _, ...rest }) => result ? { ...rest, [id]: result } : rest);
  const stopWaiting = (id: string) => setWaiting(({ [id]: _, ...rest }) => rest);
  const fail = (id: string, e: unknown) => setResult(id, e instanceof AuthLinkError ? { ok: false, text: e.message, url: e.url } : { ok: false, text: errMsg(e) });

  useEffect(() => {
    if (!Object.keys(waiting).length) return;
    const timer = window.setInterval(() => {
      const finished = Object.entries(waiting).filter(([id, flow]) => authFinished(flow, list.data?.find(item => item.id === id), Date.now()));
      if (!finished.length) return;
      setWaiting(current => {
        const next = { ...current };
        for (const [id, flow] of finished) if (next[id] === flow) delete next[id];
        return next;
      });
      setResults(current => {
        const next = { ...current };
        for (const [id] of finished) delete next[id];
        return next;
      });
      void list.refetch();
    }, 750);
    return () => window.clearInterval(timer);
  }, [waiting, list.data, list.refetch]);

  // authorize runs one connection attempt and leaves its outcome on the row.
  const authorize = async (id: string, win: Window | null, run: () => Promise<boolean>) => {
    setResult(id);
    setWaiting(w => ({ ...w, [id]: { win, until: Date.now() + 180000 } }));
    try {
      if (!await run()) stopWaiting(id);
    } catch (e) {
      win?.close();
      if (!(e instanceof AuthLinkError)) stopWaiting(id);
      fail(id, e);
    }
    await list.refetch();
  };

  const startConnect = async (c: ConnectorView, reserved?: Window | null) => {
    if (c.auth === "byo_oauth" && !c.has_client_secret) {
      setDialog({ kind: "byo", preset: presetOf(c, presets.data?.presets), connector: c });
      return;
    }
    const win = reserved === undefined ? reserveAuthWindow() : reserved;
    const owned = !c.owner_node || c.owner_node === self?.id;
    const remote = isLocal(c.url) && !owned;
    // A server that was never authorized is enabled once the login succeeds.
    const probe = !c.enabled && !c.local_auth && owned && (c.auth === "oauth" || c.preset === "import-json" || c.preset?.startsWith("discovery:"));
    await authorize(c.id, win, async () => {
      if (remote || probe) return activate(remote ? c.owner_node : "local", c.id, win);
      const { auth_url } = await connect.mutateAsync(c.id);
      openAuth(win, auth_url);
      return true;
    });
  };

  const onCreated = ({ connector: c, node: target, probe, win, token }: Created) => {
    setSearch("");
    if (!probe) { void list.refetch(); return; }
    void authorize(c.id, win, async () => {
      if (token) await api.saveConnectorCredentials(c.id, { bearer_token: token }, target === "local" ? undefined : target);
      return activate(target, c.id, win);
    });
  };

  const runTest = (c: ConnectorView) => test.mutate(c.id, {
    onSuccess: (r) => setResult(c.id, { ok: true, text: `${r.count} ${r.count === 1 ? "herramienta disponible" : "herramientas disponibles"}` }),
    onError: (e) => fail(c.id, e),
  });

  const openCredentials = (c: ConnectorView) => {
    setResult(c.id);
    setDialog(c.auth === "byo_oauth" ? { kind: "byo", preset: presetOf(c, presets.data?.presets), connector: c } : { kind: "bearer", connector: c });
  };

  const canAuthorize = (c: ConnectorView) => c.auth === "bearer" || !isLocal(c.url) || !c.owner_node || c.owner_node === mesh?.node_id;
  const actionsFor = (c: ConnectorView) => [
    { label: "Probar conexión", run: () => runTest(c) },
    ...(canAuthorize(c) && (c.auth === "byo_oauth" || c.auth === "bearer") ? [{ label: "Configurar credenciales", run: () => openCredentials(c) }] : []),
    ...(c.auth === "oauth" || c.auth === "byo_oauth" ? [{ label: "Desconectar", run: () => disconnect.mutate(c.id), disabled: !c.local_auth }] : []),
    ...(c.url === stdioURL ? [] : [{ label: "Editar", run: () => setDialog({ kind: "http", connector: c }) }]),
    { label: "Eliminar", run: () => { void askConfirm(`¿Eliminar el conector ${c.name}?`, "Eliminar").then((ok) => ok && remove.mutate(c.id)); }, danger: true, separated: true },
  ];

  const onAdd = (r: AddRequest) => setDialog(
    r.kind === "json" ? { kind: "import", source: r.source }
      : r.kind === "command" ? { kind: "stdio", command: r.command } : { kind: "http", url: r.url });

  const addEntry = async (entry: CatalogEntry, preferStdio: boolean) => {
    const remote = entry.remotes?.[0];
    if ((preferStdio || !remote) && entry.packages?.[0]) return setDialog({ kind: "stdio", entry });
    if (!remote) return;
    const preset: Preset = {
      slug: entry.slug, name: entry.name, icon: entry.icon ?? "", description: entry.description ?? "",
      url: remote.url, scope: remote.scope ?? "both", auth: remote.auth, oauth: remote.oauth ?? {},
    };
    if (remote.auth === "byo_oauth") return setDialog({ kind: "byo", preset });
    if (entry.source !== "builtin") return setDialog({ kind: "http", preset });
    // Built-in services need nothing else: add them and log in at once.
    const win = remote.auth === "oauth" ? reserveAuthWindow() : null;
    try {
      const created = await create.mutateAsync({
        slug: preset.slug, name: preset.name, icon: preset.icon, url: preset.url, scope: preset.scope,
        enabled: true, auth: preset.auth, preset: preset.slug, oauth: preset.oauth ?? {},
      });
      await list.refetch();
      if (remote.auth === "oauth") await startConnect(created, win);
    } catch { win?.close(); }
  };

  const stateOf = (entry: CatalogEntry): EntryState | undefined => {
    const c = all.find(c => c.slug === entry.slug || c.preset === entry.slug || (entry.remotes ?? []).some(r => sameURL(r.url, c.url)));
    return c && { connector: c, canConnect: describe(c, mesh, self).action === "connect", waiting: !!waiting[c.id], result: results[c.id] };
  };

  const close = () => setDialog(undefined);

  return (
    <div className="space-y-4">
      <PageHeader title="Conectores MCP" />

      <div className="sticky top-12 z-20 -mx-2 flex items-center gap-2 border-b border-slate-200 bg-slate-50 px-2 py-2 dark:border-border dark:bg-canvas sm:top-0 sm:-mx-4 sm:px-4">
        <div role="search" className="relative min-w-0 flex-1">
          <Icon icon={MagnifyingGlass} aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-slate-500 dark:text-muted" />
          <Input ref={input} value={search} onChange={e => setSearch(e.target.value)} aria-label="Buscar conectores" autoComplete="off" spellCheck={false}
            placeholder="Buscar conectores y catálogo" className="pl-9 pr-10"
            onKeyDown={e => {
              if (e.key === "Enter") setCatalogQuery(query);
              if (e.key === "Escape" && search) { e.stopPropagation(); setSearch(""); }
            }} />
          {search && (
            <button type="button" aria-label="Borrar búsqueda" onClick={() => { setSearch(""); input.current?.focus(); }}
              className="absolute right-0.5 top-1/2 grid size-8 -translate-y-1/2 place-items-center text-slate-500 hover:text-slate-900 dark:text-muted dark:hover:text-text">
              <Icon icon={X} className="size-4" />
            </button>
          )}
        </div>
        <Button type="button" onClick={() => setDialog({ kind: "add" })} className="shrink-0">
          <Icon icon={Plus} className="size-4" />Añadir
        </Button>
      </div>

      <ErrorText error={list.error ?? presets.error ?? update.error ?? enable.error ?? remove.error ?? disconnect.error} />

      <div className="space-y-8">
        <section aria-label="Tus conectores" className="min-w-0 space-y-3">
          <MyConnectors connectors={mine} total={all.length} loading={list.isPending} searching={!!query} mesh={mesh} self={self}
            waiting={waiting} results={results} disabled={enable.isPending || update.isPending}
            onConnect={(c) => void startConnect(c)}
            onCredentials={openCredentials}
            onToggle={(c) => { setResult(c.id); enable.mutate({ id: c.id, enabled: !c.enabled }); }}
            onScope={(c, scope) => update.mutate({ id: c.id, body: { ...c, scope } })}
            onMenu={(connector, x, y) => setMenu({ x, y, connector })} />
        </section>

        <section aria-label="Catálogo" className="min-w-0 space-y-3">
          <CatalogSection query={catalogQuery} creating={create.isPending} addError={create.error} stateOf={stateOf}
            onAdd={(entry, preferStdio) => void addEntry(entry, preferStdio)} onConnect={(c) => void startConnect(c)} />
        </section>
      </div>

      {menu && <ContextMenu x={menu.x} y={menu.y} actions={actionsFor(menu.connector)} onClose={() => setMenu(undefined)} label="Acciones del conector" />}
      {dialog?.kind === "add" && <AddDialog onAdd={onAdd} onClose={close} />}
      {dialog?.kind === "http" && (
        <ConnectorForm nodes={nodes} connector={dialog.connector} preset={dialog.preset} url={dialog.url} existing={all} onCreated={onCreated} onClose={close}
          onTransport={dialog.connector || dialog.preset ? undefined : () => setDialog({ kind: "stdio" })} />
      )}
      {dialog?.kind === "stdio" && (
        <StdioForm entry={dialog.entry} pkg={dialog.entry?.packages?.[0]} command={dialog.command} name={dialog.name} hint={dialog.hint} node={nodeName} existing={all}
          onCreated={onCreated} onClose={close} onTransport={dialog.entry || dialog.hint ? undefined : () => setDialog({ kind: "http" })} />
      )}
      {dialog?.kind === "import" && <ImportModal existing={all} node={nodeName} initial={dialog.source} hint={dialog.hint} onClose={close} />}
      {dialog?.kind === "byo" && <ByoWizard preset={dialog.preset} connector={dialog.connector} redirectUri={presets.data?.redirect_uri ?? ""} onClose={close} />}
      {dialog?.kind === "bearer" && <BearerDialog connector={dialog.connector} onClose={close} />}
    </div>
  );
}
