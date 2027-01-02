import { ArrowLeft, ArrowSquareOut, ArrowsClockwise, CheckCircle, Plus, Star, X } from "@phosphor-icons/react";
import { useMutation, useQueries, useQueryClient } from "@tanstack/react-query";
import { lazy, Suspense, useEffect, useState } from "react";
import { api, type FavoriteModel, type NodeStatus, type Provider } from "../../api/client";
import { useDisabledModels, useFavoriteModels, useNodeProviders } from "../../api/queries/hooks";
import { qk } from "../../api/queries/keys";
import { useAddAccount, useJob, useProviderJob, useRemoveAccount, useSetProviderEnabled, useUpdateAccount } from "../../api/queries/settings";
import { askConfirm } from "../../components/confirm";
import { Icon } from "../../components/icon";
import { Badge, Button, ErrorText, iconButton, Input, Label, Modal, Notice, pill, SearchInput, SettingGroup, StatusPill, Switch } from "../../components/ui";
import { modelId } from "../../effort";
import { ProviderIcon, useNodes } from "../composer/launch-picker";
import { ALL_NODES, useNodeDefault, type SectionProps } from "./settings-node";

// Providers are unique per node: they need a login there. With "all" this
// shows what every node has and asks to pick one to manage.
export function ProvidersSettings({ node }: SectionProps) {
  const [picked, setPicked] = useState<string>();
  if (node !== ALL_NODES) return <NodeProviders node={node} />;
  if (picked) return <NodeProviders node={picked} onBack={() => setPicked(undefined)} />;
  return <ProvidersOverview onPick={setPicked} />;
}

function ProvidersOverview({ onPick }: { onPick: (node: string) => void }) {
  const nodes = useNodes();
  const lists = useQueries({
    queries: nodes.map((n) => ({ queryKey: qk.providers(n.value), queryFn: () => api.nodeProviders(n.value) })),
  });
  return (
    <div className="space-y-6">
      <SettingGroup title="Proveedores por nodo">
        {nodes.map((n, i) => {
          const q = lists[i];
          const installed = (q.data ?? []).filter((p) => p.installed);
          return (
            <div key={n.value} className="flex items-center gap-3 px-4 py-3">
              <div className="min-w-0 flex-1">
                <div className="truncate text-sm font-medium text-slate-900 dark:text-text">{n.label}</div>
                <div className="mt-0.5 truncate text-xs text-slate-500 dark:text-muted">
                  {q.isPending
                    ? "Buscando…"
                    : q.error
                      ? "No disponible"
                      : installed.length
                        ? installed.map((p) => p.name).join(", ")
                        : "Sin proveedores instalados"}
                </div>
              </div>
              <Button type="button" variant="ghost" className="shrink-0 sm:h-8" onClick={() => onPick(n.value)}>
                Gestionar
              </Button>
            </div>
          );
        })}
      </SettingGroup>
    </div>
  );
}

// NodeProviders lists the harnesses one node detects. Each can be turned
// on or off on that node, and signed in or configured there. Calls for another
// node go through Dory to it, so it has to be connected.
function NodeProviders({ node, onBack }: { node: string; onBack?: () => void }) {
  const qc = useQueryClient();
  const nodes = useNodes();
  const nodeLabel = nodes.find((n) => n.value === node)?.label;
  const [selected, setSelected] = useState<string>();
  const [adding, setAdding] = useState(false);
  const list = useNodeProviders(node);
  const refresh = useMutation({
    mutationFn: () => api.refreshProviders(node),
    onSuccess: (providers) => {
      qc.setQueryData(qk.providers(node), providers);
      qc.invalidateQueries({ queryKey: qk.node() });
    },
  });
  // The switch flips at once; the node confirms it after.
  const toggle = useSetProviderEnabled(node, {
    onMutate: async ({ id, enabled }) => {
      await Promise.all([qc.cancelQueries({ queryKey: qk.providers(node) }), qc.cancelQueries({ queryKey: qk.node() })]);
      const previousList = qc.getQueryData<Provider[]>(qk.providers(node));
      const previousNode = qc.getQueryData<NodeStatus>(qk.node());
      if (previousList) qc.setQueryData<Provider[]>(qk.providers(node), previousList.map((p) => (p.id === id ? { ...p, enabled } : p)));
      if (previousNode) qc.setQueryData<NodeStatus>(qk.node(), { ...previousNode, providers: previousNode.providers.map((p) => (p.id === id ? { ...p, enabled } : p)) });
      return { previousList, previousNode };
    },
    onError: (_error, _vars, context) => {
      const ctx = context as { previousList?: Provider[]; previousNode?: NodeStatus } | undefined;
      if (ctx?.previousList) qc.setQueryData(qk.providers(node), ctx.previousList);
      if (ctx?.previousNode) qc.setQueryData(qk.node(), ctx.previousNode);
    },
    onSettled: () => {
      qc.invalidateQueries({ queryKey: qk.providers() });
      qc.invalidateQueries({ queryKey: qk.node() });
    },
  });
  const providers = list.data ?? [];
  const baseProviders = providers.filter((p) => p.id === driver(p));
  const current = providers.find((p) => p.id === selected) ?? providers.find((p) => p.installed) ?? providers[0];

  return (
    <div className="space-y-6">
      <ErrorText error={list.error ?? toggle.error ?? refresh.error} />

      <SettingGroup
        title={onBack && nodeLabel ? nodeLabel : "Proveedores"}
        action={
          <div className="flex w-full items-center gap-2 sm:w-auto">
            {onBack && (
              <Button type="button" variant="ghost" className="flex-1 sm:h-8 sm:flex-none" onClick={onBack}>
                <Icon icon={ArrowLeft} className="size-3.5" aria-hidden="true" />
                Todos los nodos
              </Button>
            )}
            {baseProviders.length > 0 && (
              <Button
                type="button"
                variant="ghost"
                className="flex-1 sm:h-8 sm:flex-none"
                onClick={() => setAdding(true)}
              >
                <Icon icon={Plus} className="size-3.5" aria-hidden="true" />
                Añadir proveedor
              </Button>
            )}
            <button
              type="button"
              title="Comprobar estado de todos los proveedores"
              aria-label="Comprobar estado de todos los proveedores"
              disabled={refresh.isPending}
              onClick={() => refresh.mutate()}
              className={`${iconButton} min-h-11 min-w-11 sm:min-h-0 sm:min-w-8`}
            >
              <Icon icon={ArrowsClockwise} className={`size-4 ${refresh.isPending ? "animate-spin" : ""}`} aria-hidden="true" />
            </button>
          </div>
        }
      >
        {list.isPending ? (
          <div className="p-4"><Notice>Buscando proveedores…</Notice></div>
        ) : providers.length === 0 ? (
          <div className="p-4"><Notice>No hay proveedores disponibles.</Notice></div>
        ) : (
          <div className="grid md:h-[min(36rem,calc(100vh-14rem))] md:grid-cols-[minmax(0,16rem)_minmax(0,1fr)]">
            <div className="flex min-h-0 flex-col border-b border-slate-200 dark:border-border md:overflow-y-auto md:border-b-0 md:border-r">
              <ul aria-label="Proveedores" className="divide-y divide-slate-200 dark:divide-border">
                {providers.map((p) => {
                  const active = p.id === current?.id;
                  const st = statusOf(p);
                  const ver = version(p);
                  return (
                    <li
                      key={p.id}
                      className={`flex items-center gap-2 px-3 py-2 ${active ? "bg-slate-100 dark:bg-raised" : "hover:bg-slate-50 dark:hover:bg-raised/50"}`}
                    >
                      <button
                        type="button"
                        onClick={() => setSelected(p.id)}
                        aria-current={active ? "true" : undefined}
                        className="flex min-h-11 min-w-0 flex-1 items-center gap-2.5 rounded-md text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-mark sm:min-h-0 sm:py-0.5"
                      >
                        <ProviderIcon driver={driver(p)} />
                        <span className="min-w-0 flex-1">
                          <span className="flex items-baseline gap-1.5">
                            <span className="truncate text-sm font-medium text-slate-900 dark:text-text">{p.name}</span>
                            {p.installed && ver && (
                              <span className="shrink-0 tabular-nums text-[0.6875rem] text-slate-500 dark:text-muted">{ver}</span>
                            )}
                          </span>
                          <span className="mt-0.5 flex items-center gap-1.5 text-xs text-slate-500 dark:text-muted">
                            <span className={`size-1.5 shrink-0 rounded-full ${st.dot}`} aria-hidden="true" />
                            <span className="truncate">{summary(p)}</span>
                          </span>
                        </span>
                      </button>
                      {p.installed && (
                        <Switch
                          label={`${p.enabled === false ? "Activar" : "Desactivar"} ${p.name}`}
                          checked={p.enabled !== false}
                          disabled={toggle.isPending}
                          onChange={(enabled) => toggle.mutate({ id: p.id, enabled })}
                        />
                      )}
                    </li>
                  );
                })}
              </ul>
              {baseProviders.length > 0 && (
                <div className="border-t border-slate-200 p-2 dark:border-border">
                  <Button type="button" variant="ghost" className="w-full sm:h-8" onClick={() => setAdding(true)}>
                    <Icon icon={Plus} className="size-3.5" aria-hidden="true" />
                    Añadir proveedor
                  </Button>
                </div>
              )}
            </div>
            {current && <ProviderDetail key={`${node}/${current.id}`} node={node} provider={current} />}
          </div>
        )}
      </SettingGroup>

      {adding && baseProviders.length > 0 && (
        <AddProviderWizard
          node={node}
          providers={baseProviders}
          onClose={() => setAdding(false)}
          onDone={(id) => {
            setAdding(false);
            if (id) setSelected(id);
          }}
        />
      )}
    </div>
  );
}

const driver = (p: Provider) => p.driver ?? p.id;
const multi = (p: Provider) => p.capabilities.includes("accounts");

// Extract the semantic version token from outputs like "2.1.358 (Claude Code)",
// "codex-cli 0.180.0" or "opencode v2.7.0".
const version = (p: Provider) => {
  if (!p.version) return "";
  const m = p.version.match(/v?(\d+(?:\.\d+)+[^\s)]*)/);
  return m ? m[1] : p.version.split(" ")[0] || "";
};

const statusOf = (p: Provider): { tone: "green" | "amber" | "red" | "slate"; dot: string; label: string } => {
  if (!p.installed) return { tone: "slate", dot: "bg-slate-400", label: "No instalado" };
  if (p.enabled === false) return { tone: "slate", dot: "bg-slate-400", label: "Desactivado" };
  if (p.check_error === "version") return { tone: "red", dot: "bg-danger", label: "Error de ejecución" };
  if (p.check_error === "session") return { tone: "red", dot: "bg-danger", label: "Error de sesión" };
  if (p.logged_in === undefined || !p.capabilities.includes("login")) return { tone: "green", dot: "bg-success", label: "Instalado" };
  return p.logged_in
    ? { tone: "green", dot: "bg-success", label: "Con sesión" }
    : { tone: "amber", dot: "bg-warning", label: "Sin sesión" };
};

const summary = (p: Provider) => {
  const st = statusOf(p);
  if (p.installed && p.enabled !== false && p.logged_in && p.account) return p.account;
  return st.label;
};

// Only remember process IDs when switching providers. Credentials stay out of storage.
const ProviderLogin = lazy(() => import("./provider-login"));
const activeJobs = new Map<string, string>();

// ProviderDetail shows one harness on a node in four sections:
// Estado, Configuración, Runtime and Modelos.
function ProviderDetail({ node, provider: p }: { node: string; provider: Provider }) {
  const qc = useQueryClient();
  const key = JSON.stringify([node, p.id]);
  const [job, setJob] = useState(() => activeJobs.get(key));
  const dismiss = () => {
    activeJobs.delete(key);
    setJob(undefined);
  };
  const start = useProviderJob(node, p.id, {
    onSuccess: (j) => {
      activeJobs.set(key, j.id);
      setJob(j.id);
    },
  });
  const state = useJob(node, job, {
    enabled: !!job,
    gcTime: 0,
    refetchInterval: (q) => (q.state.data?.done ? false : q.state.data?.interactive ? 250 : 1000),
  });
  useEffect(() => {
    if (state.data?.done) {
      if (activeJobs.get(key) === job) activeJobs.delete(key);
      qc.invalidateQueries({ queryKey: qk.node() });
      qc.invalidateQueries({ queryKey: qk.providers(node) });
      if (!state.data.error && state.data.kind === "login") {
        setJob(undefined);
      }
    }
  }, [state.data?.done, state.data?.error, state.data?.kind, job, key, node, qc]);

  const extra = p.id !== driver(p);
  const initialName = p.name === p.driver_name && !extra ? "" : p.name;
  const initialHome = p.home ?? "";
  const [name, setName] = useState(initialName);
  const [home, setHome] = useState(initialHome);
  const harnessHome = p.default_home ?? "";

  const done = () => {
    qc.invalidateQueries({ queryKey: qk.providers() });
    qc.invalidateQueries({ queryKey: qk.node() });
  };
  const snapshot = () => qc.getQueryData<Provider[]>(qk.providers(node));
  const save = useUpdateAccount(node, p.id, { name, home }, {
    onMutate: async () => {
      await qc.cancelQueries({ queryKey: qk.providers(node) });
      const previous = snapshot();
      if (previous) {
        const display = name.trim() || p.driver_name;
        qc.setQueryData<Provider[]>(qk.providers(node), previous.map((x) => (x.id === p.id ? { ...x, name: display, home } : x)));
      }
      return { previous };
    },
    onError: (_error, _vars, context) => {
      const previous = (context as { previous?: Provider[] } | undefined)?.previous;
      if (previous) qc.setQueryData(qk.providers(node), previous);
    },
    onSuccess: done,
  });
  const remove = useRemoveAccount(node, p.id, {
    onMutate: async () => {
      await qc.cancelQueries({ queryKey: qk.providers(node) });
      const previous = snapshot();
      if (previous) qc.setQueryData<Provider[]>(qk.providers(node), previous.filter((x) => x.id !== p.id));
      return { previous };
    },
    onError: (_error, _vars, context) => {
      const previous = (context as { previous?: Provider[] } | undefined)?.previous;
      if (previous) qc.setQueryData(qk.providers(node), previous);
    },
    onSuccess: done,
  });

  const commit = () => {
    const trimmedName = name.trim();
    const trimmedHome = home.trim();
    if (extra && (!trimmedName || !trimmedHome)) return;
    if (trimmedName === initialName.trim() && trimmedHome === initialHome.trim()) return;
    save.mutate();
  };

  const onRemove = async () => {
    const ok = await askConfirm(`¿Eliminar ${p.name}? No se borran los archivos de su carpeta.`, "Eliminar");
    if (ok) remove.mutate();
  };

  const logout = useMutation({
    mutationFn: () => api.logoutProvider(node, p.id),
    onSuccess: done,
  });

  const onLogout = async () => {
    const ok = await askConfirm(`¿Cerrar sesión en ${p.name}? Tendrás que volver a iniciar sesión para usarlo.`, "Cerrar sesión", false);
    if (ok) logout.mutate();
  };

  const busy = start.isPending || logout.isPending || (!!job && !state.data?.done);
  const can = (action: string) => p.capabilities.includes(action);
  const login = state.data?.kind === "login" && !state.data.done;
  const st = statusOf(p);
  const ver = version(p);

  return (
    <div className="min-h-0 min-w-0 space-y-5 p-4 md:overflow-y-auto">
      {/* 1. Estado */}
      <section className="space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <ProviderIcon driver={driver(p)} />
          <h3 className="min-w-0 truncate text-base font-semibold text-slate-900 dark:text-text">{p.name}</h3>
          <StatusPill tone={st.tone}>{st.label}</StatusPill>
          {p.installed && ver && <Badge><span className="tabular-nums">{ver}</span></Badge>}
        </div>
        {p.account && (
          <div className="flex items-center justify-between gap-2 text-xs">
            <span className="text-slate-500 dark:text-muted">Cuenta / plan</span>
            <span className="font-medium text-slate-900 dark:text-text">{p.account}</span>
          </div>
        )}
        <Label text="Nombre visible">
          <Input
            className="sm:h-8"
            value={name}
            onChange={(e) => setName(e.target.value)}
            onBlur={commit}
            onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); e.currentTarget.blur(); } }}
            placeholder={extra ? "" : p.driver_name}
            required={extra}
          />
        </Label>
      </section>

      {/* 2. Configuración */}
      <section className="space-y-3 border-t border-slate-200 pt-4 dark:border-border">
        <span className="block text-xs font-medium text-slate-500 dark:text-muted">Configuración</span>
        <div className="divide-y divide-slate-200 rounded-lg border border-slate-200 dark:divide-border dark:border-border">
          <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5">
            <div className="min-w-0">
              <div className="text-sm font-medium text-slate-900 dark:text-text">CLI</div>
              <div className="text-xs text-slate-500 dark:text-muted">
                {p.installed ? `Instalada${ver ? ` (${ver})` : ""}` : "No instalada"}
              </div>
            </div>
            {can("install") && (
              <Button type="button" variant={p.installed ? "ghost" : "default"} className="sm:h-8" disabled={busy} onClick={() => start.mutate("install")}>
                {p.installed ? "Reparar" : "Instalar"}
              </Button>
            )}
          </div>
          {can("login") && (
            <div>
              <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5">
                <div className="min-w-0">
                  <div className="text-sm font-medium text-slate-900 dark:text-text">Cuenta</div>
                  <div className="text-xs text-slate-500 dark:text-muted">
                    {p.logged_in ? (p.account || "Sesión iniciada") : "Sin sesión"}
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    type="button"
                    variant={p.logged_in ? "ghost" : "default"}
                    className="sm:h-8"
                    disabled={busy}
                    onClick={() => start.mutate("login")}
                  >
                    {p.logged_in ? "Cambiar cuenta" : "Iniciar sesión"}
                  </Button>
                  {p.logged_in && can("logout") && (
                    <Button
                      type="button"
                      variant="danger"
                      className="sm:h-8"
                      disabled={busy}
                      onClick={onLogout}
                    >
                      {logout.isPending ? "Cerrando…" : "Cerrar sesión"}
                    </Button>
                  )}
                </div>
              </div>
              {job && state.data && state.data.kind === "login" && (
                <div className="border-t border-slate-200 bg-slate-50/70 p-3 dark:border-border dark:bg-raised/40">
                  <JobOutput inline node={node} jobId={job} provider={p} data={state.data} onDismiss={dismiss} />
                </div>
              )}
            </div>
          )}
        </div>

        {login && driver(p) === "codex" && (
          <p className="text-xs text-slate-600 dark:text-text-secondary">
            Abre el enlace e introduce el código de dispositivo en el navegador.
          </p>
        )}

        <ErrorText error={start.error ?? state.error ?? logout.error} />
        {job && state.error && (
          <Button type="button" variant="ghost" className="sm:h-8" onClick={dismiss}>
            Dejar de consultar el proceso
          </Button>
        )}
        {job && state.data && state.data.kind !== "login" && (
          <JobOutput node={node} jobId={job} provider={p} data={state.data} onDismiss={dismiss} />
        )}
      </section>

      {/* 3. Runtime */}
      {(p.bin || multi(p)) && (
        <section className="space-y-3 border-t border-slate-200 pt-4 dark:border-border">
          <span className="block text-xs font-medium text-slate-500 dark:text-muted">Runtime</span>
          {p.bin && (
            <div className="space-y-1">
              <span className="block text-xs text-slate-500 dark:text-muted">Ruta del binario</span>
              <code className="block truncate rounded-md border border-slate-200 bg-slate-50 px-2.5 py-1.5 font-mono text-xs text-slate-700 dark:border-border dark:bg-canvas dark:text-text-secondary" title={p.bin}>
                {p.bin}
              </code>
            </div>
          )}
          {multi(p) && (
            <Label text={`Carpeta de configuración${p.config_env ? ` (${p.config_env})` : ""}`}>
              <Input
                className="font-mono text-xs sm:h-8"
                value={home}
                onChange={(e) => setHome(e.target.value)}
                onBlur={commit}
                onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); e.currentTarget.blur(); } }}
                placeholder={extra ? "" : harnessHome}
                required={extra}
              />
              {!extra && <span className="block text-xs text-slate-500 dark:text-muted">Skills, comandos, sesiones y uso se leen de aquí.</span>}
            </Label>
          )}
          {extra && (
            <Button type="button" variant="danger" className="sm:h-8" disabled={remove.isPending} onClick={onRemove}>
              Eliminar proveedor
            </Button>
          )}
          <ErrorText error={save.error ?? remove.error} />
        </section>
      )}

      {/* 4. Modelos */}
      <ModelsList provider={p} />
    </div>
  );
}

function JobOutput({ node, jobId, provider: p, data, onDismiss, inline = false }: {
  node: string;
  jobId: string;
  provider: Provider;
  data: { kind: "login" | "update" | "install"; done: boolean; error?: string; interactive?: boolean; output: string; accepts_code?: boolean };
  onDismiss: () => void;
  inline?: boolean;
}) {
  const url = data.output.match(/https?:\/\/\S+/)?.[0];
  const isLogin = data.kind === "login" && !data.interactive;
  const providerLabel = p.driver_name || p.name;
  const frame = inline ? "space-y-3" : "space-y-3 rounded-lg border border-slate-200 bg-slate-50 p-3 dark:border-border dark:bg-canvas";

  if (isLogin && !data.done) {
    return (
      <div className={frame}>
        <div className="flex items-center justify-between gap-2">
          <span className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 dark:text-text-secondary">
            <Icon icon={ArrowsClockwise} className="size-3.5 animate-spin text-accent dark:text-accent-text" aria-hidden="true" />
            Inicio de sesión
          </span>
          <button type="button" title="Cerrar" aria-label="Cerrar" className={iconButton} onClick={onDismiss}>
            <Icon icon={X} className="size-3.5" aria-hidden="true" />
          </button>
        </div>

        {url ? (
          <div className="flex flex-wrap items-center gap-2">
            <a
              href={url}
              target="_blank"
              rel="noreferrer"
              className={`${pill} min-h-11 justify-center sm:h-8 sm:min-h-0`}
            >
              Abrir navegador
              <Icon icon={ArrowSquareOut} className="size-3.5" aria-hidden="true" />
            </a>
          </div>
        ) : (
          <p className="text-xs text-slate-500 dark:text-muted">Preparando inicio de sesión…</p>
        )}

        {p.capabilities.includes("login_code") && data.accepts_code !== undefined && (
          <LoginCodeForm key={jobId} node={node} id={jobId} providerName={providerLabel} acceptsCode={data.accepts_code} onSubmitted={onDismiss} />
        )}
      </div>
    );
  }

  return (
    <div className={frame}>
      <div className="mb-2 flex items-center gap-2 text-xs font-medium text-slate-700 dark:text-text-secondary">
        <span>
          {{ login: "Inicio de sesión", update: "Actualización", install: "Instalación" }[data.kind]}
          {" · "}
          {data.done ? (data.error ? `error (${data.error})` : "terminado") : "en curso…"}
        </span>
        {data.done && (
          <button type="button" title="Cerrar" aria-label="Cerrar" className={`ml-auto ${iconButton}`} onClick={onDismiss}>
            <Icon icon={X} className="size-3.5" aria-hidden="true" />
          </button>
        )}
      </div>
      {data.interactive && !data.done && (
        <Suspense fallback={<p className="text-xs text-slate-500 dark:text-muted">Abriendo inicio de sesión…</p>}>
          <ProviderLogin key={jobId} node={node} id={jobId} output={data.output} />
        </Suspense>
      )}
      {!data.interactive && (data.output || !data.done) && (
        <pre className="max-h-48 overflow-auto whitespace-pre-wrap break-all font-mono text-xs text-slate-700 dark:text-text">
          {data.output || "Esperando salida…"}
        </pre>
      )}
    </div>
  );
}

function ModelsList({ provider: p }: { provider: Provider }) {
  const qc = useQueryClient();
  const [query, setQuery] = useState("");
  const { data: favorites = [] } = useFavoriteModels();
  const { data: disabled = [] } = useDisabledModels();

  const saveFavorites = useMutation({
    mutationFn: api.setFavoriteModels,
    onMutate: (next) => {
      const previous = qc.getQueryData<FavoriteModel[]>(qk.favoriteModels());
      qc.setQueryData(qk.favoriteModels(), next);
      void qc.cancelQueries({ queryKey: qk.favoriteModels() });
      return { previous };
    },
    onError: (_err, _next, ctx) => {
      if (ctx?.previous !== undefined) qc.setQueryData(qk.favoriteModels(), ctx.previous);
    },
    onSuccess: (saved) => {
      qc.setQueryData(qk.favoriteModels(), saved);
    },
  });

  const saveDisabled = useMutation({
    mutationFn: api.setDisabledModels,
    onMutate: (next) => {
      const previous = qc.getQueryData<FavoriteModel[]>(qk.disabledModels());
      qc.setQueryData(qk.disabledModels(), next);
      void qc.cancelQueries({ queryKey: qk.disabledModels() });
      return { previous };
    },
    onError: (_err, _next, ctx) => {
      if (ctx?.previous !== undefined) qc.setQueryData(qk.disabledModels(), ctx.previous);
    },
    onSuccess: (saved) => {
      qc.setQueryData(qk.disabledModels(), saved);
    },
  });

  const isFav = (slug: string) => favorites.some((f) => f.provider === p.id && f.model === slug);
  const toggleFav = (slug: string) => {
    const next = isFav(slug)
      ? favorites.filter((f) => !(f.provider === p.id && f.model === slug))
      : [...favorites, { provider: p.id, model: slug }];
    saveFavorites.mutate(next);
  };

  const isDisabled = (slug: string) => disabled.some((d) => d.provider === p.id && d.model === slug);
  const setModelEnabled = (slug: string, enabled: boolean) => {
    const next = enabled
      ? disabled.filter((d) => !(d.provider === p.id && d.model === slug))
      : [...disabled, { provider: p.id, model: slug }];
    saveDisabled.mutate(next);
  };

  const allModels = p.models ?? [];
  const q = query.trim().toLowerCase();
  const shown = q
    ? allModels.filter((m) => m.name.toLowerCase().includes(q) || m.slug.toLowerCase().includes(q))
    : allModels;
  const allEnabled = shown.length > 0 && shown.every((m) => !isDisabled(modelId(m)));
  const toggleAll = () => {
    const ids = new Set(shown.map((m) => modelId(m)));
    const next = allEnabled
      ? [
          ...disabled.filter((d) => !(d.provider === p.id && ids.has(d.model))),
          ...shown.map((m) => ({ provider: p.id, model: modelId(m) })),
        ]
      : disabled.filter((d) => !(d.provider === p.id && ids.has(d.model)));
    saveDisabled.mutate(next);
  };

  return (
    <div className="space-y-2 border-t border-slate-200 pt-4 dark:border-border">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-medium text-slate-500 dark:text-muted">Modelos</span>
        {allModels.length > 0 && (
          <span className="text-xs text-slate-500 dark:text-muted">
            {q ? `${shown.length} / ${allModels.length}` : allModels.length}
          </span>
        )}
      </div>
      {allModels.length > 0 && (
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
          <SearchInput
            className="flex-1 [&_input]:sm:h-8"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onClear={() => setQuery("")}
            placeholder="Buscar modelos"
            aria-label="Buscar modelos"
          />
          <Button
            type="button"
            variant="ghost"
            className="shrink-0 sm:h-8"
            disabled={shown.length === 0}
            onClick={toggleAll}
          >
            {allEnabled ? "Desactivar todos" : "Activar todos"}
          </Button>
        </div>
      )}
      {allModels.length === 0 ? (
        <p className="text-xs text-slate-500 dark:text-muted">Sin modelos disponibles.</p>
      ) : shown.length === 0 ? (
        <p className="text-xs text-slate-500 dark:text-muted">Ningún modelo coincide con la búsqueda.</p>
      ) : (
        <ul className="divide-y divide-slate-200 rounded-lg border border-slate-200 dark:divide-border dark:border-border">
          {shown.map((m) => {
            const id = modelId(m);
            const fav = isFav(id);
            const enabled = !isDisabled(id);
            return (
              <li key={id || m.name} className="flex items-center gap-2 px-3 py-2">
                <span className={`min-w-0 flex-1 truncate text-sm ${enabled ? "text-slate-900 dark:text-text" : "text-slate-500 line-through dark:text-muted"}`}>
                  {m.name}
                </span>
                <button
                  type="button"
                  title={fav ? "Quitar de favoritos" : "Añadir a favoritos"}
                  aria-label={fav ? `Quitar ${m.name} de favoritos` : `Añadir ${m.name} a favoritos`}
                  aria-pressed={fav}
                  onClick={() => toggleFav(id)}
                  className={`${iconButton} min-h-11 min-w-11 sm:min-h-0 sm:min-w-8 ${fav ? "!text-warning-text" : ""}`}
                >
                  <Icon icon={Star} weight={fav ? "fill" : "regular"} className="size-4" aria-hidden="true" />
                </button>
                <Switch
                  label={`${enabled ? "Desactivar" : "Activar"} ${m.name}`}
                  checked={enabled}
                  onChange={(on) => setModelEnabled(id, on)}
                />
              </li>
            );
          })}
        </ul>
      )}
      <ErrorText error={saveFavorites.error ?? saveDisabled.error} />
    </div>
  );
}

function LoginCodeForm({ node, id, providerName, acceptsCode, onSubmitted }: { node: string; id: string; providerName: string; acceptsCode: boolean; onSubmitted?: () => void }) {
  const qc = useQueryClient();
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<unknown>();
  if (!acceptsCode) return <ErrorText error={error} />;
  return (
    <form
      className="space-y-2"
      onSubmit={async (event) => {
        event.preventDefault();
        const form = event.currentTarget;
        const code = String(new FormData(form).get("code") ?? "").trim();
        if (!code || sending) return;
        setSending(true);
        setError(undefined);
        try {
          await api.submitLoginCode(node, id, code);
          form.reset();
          qc.invalidateQueries({ queryKey: qk.providers(node) });
          qc.invalidateQueries({ queryKey: qk.node() });
          onSubmitted?.();
        } catch (err) {
          setError(err);
        } finally {
          setSending(false);
        }
      }}
    >
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
        <Input
          name="code"
          type="password"
          className="min-w-0 flex-1 sm:h-8"
          placeholder={`Código de ${providerName}`}
          aria-label="Código de autorización"
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          maxLength={2048}
          required
        />
        <Button type="submit" className="shrink-0 sm:h-8" disabled={sending}>
          {sending ? "Enviando…" : "Confirmar"}
        </Button>
      </div>
      <ErrorText error={error} />
    </form>
  );
}

// AddProviderWizard guides the user step by step to pick a supported provider,
// configure an account when supported, and install or sign in.
function AddProviderWizard({ node, providers, onClose, onDone }: {
  node: string;
  providers: Provider[];
  onClose: () => void;
  onDone: (id?: string) => void;
}) {
  const qc = useQueryClient();
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [picked, setPicked] = useState<Provider>(providers[0]);
  const [targetId, setTargetId] = useState<string>(providers[0].id);
  const [name, setName] = useState("");
  const [home, setHome] = useState("");
  const [job, setJob] = useState<string>();

  const accounts = useNodeDefault(node, (d) => d.accounts, "");
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "cuenta";

  const add = useAddAccount(node, { driver: picked.id, name, home }, {
    onSuccess: (a) => {
      qc.invalidateQueries({ queryKey: qk.providers() });
      qc.invalidateQueries({ queryKey: qk.node() });
      setTargetId(a.id);
      setStep(3);
    },
  });

  const start = useProviderJob(node, targetId, {
    onSuccess: (j) => setJob(j.id),
  });
  const state = useJob(node, job, {
    enabled: !!job,
    gcTime: 0,
    refetchInterval: (q) => (q.state.data?.done ? false : q.state.data?.interactive ? 250 : 1000),
  });

  useEffect(() => {
    if (state.data?.done) {
      qc.invalidateQueries({ queryKey: qk.node() });
      qc.invalidateQueries({ queryKey: qk.providers(node) });
    }
  }, [state.data?.done, node, qc]);

  const liveProviders = qc.getQueryData<Provider[]>(qk.providers(node)) ?? providers;
  const targetProvider = liveProviders.find((p) => p.id === targetId) ?? picked;
  const busy = start.isPending || (!!job && !state.data?.done);

  const choose = (p: Provider) => {
    setPicked(p);
    setTargetId(p.id);
    setName("");
    setHome("");
    setJob(undefined);
    if (multi(p) && p.installed) {
      setStep(2);
    } else {
      setStep(3);
    }
  };

  const steps = multi(picked) && picked.installed
    ? ["Proveedor", "Cuenta", "Sesión"]
    : ["Proveedor", "Sesión"];
  const activeIdx = step === 1 ? 0 : step === 2 ? 1 : steps.length - 1;

  return (
    <Modal title="Añadir proveedor" onClose={onClose}>
      <div className="flex items-center gap-2 border-b border-slate-200 pb-2.5 text-xs dark:border-border">
        {steps.map((label, i) => (
          <span key={label} className={`flex items-center gap-1.5 ${i === activeIdx ? "font-medium text-slate-900 dark:text-text" : "text-slate-500 dark:text-muted"}`}>
            <span className={`grid size-5 place-items-center rounded-full text-[0.6875rem] ${i === activeIdx ? "bg-accent text-white" : "bg-slate-100 dark:bg-raised"}`}>
              {i + 1}
            </span>
            <span>{label}</span>
          </span>
        ))}
      </div>

      {step === 1 && (
        <div className="space-y-2">
          <p className="text-xs text-slate-500 dark:text-muted">Elige un proveedor para configurarlo en este nodo.</p>
          <ul className="divide-y divide-slate-200 rounded-lg border border-slate-200 dark:divide-border dark:border-border">
            {providers.map((p) => (
              <li key={p.id}>
                <button
                  type="button"
                  onClick={() => choose(p)}
                  className="flex min-h-11 w-full items-center gap-3 px-3 py-2.5 text-left hover:bg-slate-50 dark:hover:bg-raised/60"
                >
                  <ProviderIcon driver={driver(p)} />
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-sm font-medium text-slate-900 dark:text-text">{p.driver_name || p.name}</div>
                    <div className="text-xs text-slate-500 dark:text-muted">
                      {!p.installed ? "Requiere instalación" : multi(p) ? "Añadir nueva cuenta" : p.logged_in ? "Ya conectado" : "Iniciar sesión"}
                    </div>
                  </div>
                  <StatusPill tone={statusOf(p).tone}>{statusOf(p).label}</StatusPill>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}

      {step === 2 && (
        <form
          className="space-y-3"
          onSubmit={(e) => { e.preventDefault(); if (name.trim()) add.mutate(); }}
        >
          <div className="flex items-center gap-2 text-sm font-medium text-slate-900 dark:text-text">
            <ProviderIcon driver={driver(picked)} />
            <span>{picked.driver_name || picked.name}</span>
          </div>
          <Label text="Nombre visible">
            <Input
              placeholder="p. ej. Trabajo"
              value={name}
              onChange={(e) => setName(e.target.value)}
              required
              autoFocus
            />
          </Label>
          <Label text={`Carpeta de configuración${picked.config_env ? ` (${picked.config_env})` : ""}`}>
            <Input
              placeholder={accounts ? `${accounts}/${picked.id}-${slug}` : picked.config_env ?? ""}
              value={home}
              onChange={(e) => setHome(e.target.value)}
            />
          </Label>
          <ErrorText error={add.error} />
          <div className="flex justify-between gap-2 pt-1">
            <Button type="button" variant="ghost" className="sm:h-8" onClick={() => setStep(1)}>
              Atrás
            </Button>
            <Button type="submit" className="sm:h-8" disabled={!name.trim() || add.isPending}>
              {add.isPending ? "Creando…" : "Continuar"}
            </Button>
          </div>
        </form>
      )}

      {step === 3 && (
        <div className="space-y-3">
          <div className="flex items-center gap-2">
            <ProviderIcon driver={driver(targetProvider)} />
            <span className="text-sm font-medium text-slate-900 dark:text-text">{name || targetProvider.name}</span>
            <StatusPill tone={statusOf(targetProvider).tone}>{statusOf(targetProvider).label}</StatusPill>
          </div>

          {!targetProvider.installed && targetProvider.capabilities.includes("install") ? (
            <div className="space-y-2">
              <p className="text-xs text-slate-500 dark:text-muted">Este proveedor no está instalado en el nodo.</p>
              <Button type="button" className="sm:h-8" disabled={busy} onClick={() => start.mutate("install")}>
                Instalar
              </Button>
            </div>
          ) : targetProvider.logged_in ? (
            <div className="flex items-center gap-2 text-sm text-success-text">
              <Icon icon={CheckCircle} weight="fill" className="size-4 shrink-0" aria-hidden="true" />
              <span>Sesión iniciada correctamente.</span>
            </div>
          ) : targetProvider.capabilities.includes("login") ? (
            <div className="space-y-2">
              <p className="text-xs text-slate-500 dark:text-muted">Inicia sesión para empezar a usar este proveedor.</p>
              <Button type="button" className="sm:h-8" disabled={busy} onClick={() => start.mutate("login")}>
                Iniciar sesión
              </Button>
            </div>
          ) : (
            <p className="text-xs text-slate-500 dark:text-muted">Proveedor listo para usar.</p>
          )}

          <ErrorText error={start.error ?? state.error} />
          {job && state.data && (
            <JobOutput node={node} jobId={job} provider={targetProvider} data={state.data} onDismiss={() => setJob(undefined)} />
          )}

          <div className="flex justify-between gap-2 pt-1">
            <Button type="button" variant="ghost" className="sm:h-8" onClick={() => setStep(1)}>
              Atrás
            </Button>
            <Button type="button" className="sm:h-8" onClick={() => onDone(targetId)}>
              Listo
            </Button>
          </div>
        </div>
      )}
    </Modal>
  );
}
