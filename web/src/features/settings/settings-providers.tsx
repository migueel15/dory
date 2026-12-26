import { useMutation,useQueries,useQueryClient } from "@tanstack/react-query";
import { lazy,Suspense,useEffect,useState } from "react";
import { api,type NodeStatus,type Provider } from "../../api/client";
import { useNodeProviders } from "../../api/queries/hooks";
import { qk } from "../../api/queries/keys";
import { useAddAccount,useJob,useProviderJob,useRemoveAccount,useSetProviderEnabled,useUpdateAccount } from "../../api/queries/settings";
import { Button, ErrorText, Input, Select, Switch } from "../../components/ui";
import { ProviderIcon,useNodes } from "../composer/launch-picker";
import { ALL_NODES,useNodeDefault,type SectionProps } from "./settings-node";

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
  const lists = useQueries({ queries: nodes.map((n) => ({ queryKey: qk.providers(n.value), queryFn: () => api.nodeProviders(n.value) })) });
  return (
    <div className="space-y-5">
      <h2 className="text-lg font-semibold">Proveedores</h2>
      <p className="text-sm text-slate-600 dark:text-muted">Los proveedores necesitan iniciar sesión en cada nodo. Elige un nodo arriba, o pulsa Gestionar, para cambiarlos.</p>
      <ul className="divide-y divide-slate-200 rounded-xl border border-slate-200 dark:divide-border dark:border-border">
        {nodes.map((n, i) => (
          <li key={n.value} className="flex flex-wrap items-center gap-3 px-4 py-3">
            <span className="min-w-32 font-semibold">{n.label}</span>
            <span className="min-w-0 flex-1 text-sm text-slate-600 dark:text-muted">
              {lists[i].isPending ? "Buscando…" : lists[i].error ? "No disponible" : (lists[i].data ?? []).filter((p) => p.installed).map((p) => p.name).join(", ") || "Sin proveedores instalados"}
            </span>
            <Button variant="ghost" onClick={() => onPick(n.value)}>Gestionar</Button>
          </li>
        ))}
      </ul>
    </div>
  );
}

// NodeProviders lists the harnesses one node detects. Each can be turned
// on or off on that node, and signed in or updated there. Calls for another
// node go through Dory to it, so it has to be connected.
function NodeProviders({ node, onBack }: { node: string; onBack?: () => void }) {
  const qc = useQueryClient();
  const [selected, setSelected] = useState<string>();
  const list = useNodeProviders(node);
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
  const current = providers.find((p) => p.id === selected) ?? providers.find((p) => p.installed) ?? providers[0];
  return (
    <div className="space-y-5">
      <div className="flex items-center gap-3">
        <h2 className="text-lg font-semibold">Proveedores</h2>
        {onBack && <Button variant="ghost" onClick={onBack}>Todos los nodos</Button>}
      </div>
      <AddAccount node={node} providers={providers.filter((p) => p.id === driver(p) && multi(p))} onAdded={(id) => setSelected(id)} />
      {list.isPending && <p className="text-sm text-slate-500 dark:text-muted">Buscando proveedores…</p>}
      <ErrorText error={list.error ?? toggle.error} />
      {providers.length > 0 && (
        <div className="grid overflow-hidden rounded-xl border border-slate-200 dark:border-border md:grid-cols-[minmax(0,18rem)_minmax(0,1fr)]">
          <ul aria-label="Proveedores" className="divide-y divide-slate-200 border-b border-slate-200 dark:divide-border dark:border-border md:border-b-0 md:border-r">
            {providers.map((p) => (
              <li key={p.id} className={`flex items-center gap-3 px-4 py-3 ${p.id === current?.id ? "bg-slate-100 dark:bg-raised" : ""}`}>
                <button type="button" onClick={() => setSelected(p.id)} className="flex min-w-0 flex-1 items-start gap-3 text-left">
                  <ProviderIcon driver={p.id} />
                  <span className="min-w-0">
                    <span className="flex items-baseline gap-2">
                      <span className="font-semibold">{p.name}</span>
                      {p.installed && <span className="font-mono text-xs text-slate-500 dark:text-muted">{version(p)}</span>}
                    </span>
                    <span className="block text-xs text-slate-500 dark:text-muted">{summary(p)}</span>
                  </span>
                </button>
                {p.installed && (
                  <Switch label={`${p.enabled === false ? "Activar" : "Desactivar"} ${p.name}`} checked={p.enabled !== false}
                    disabled={toggle.isPending} onChange={(enabled) => toggle.mutate({ id: p.id, enabled })} />
                )}
              </li>
            ))}
          </ul>
          {current && <ProviderDetail key={`${node}/${current.id}`} node={node} provider={current} />}
        </div>
      )}
    </div>
  );
}

const driver = (p: Provider) => p.driver ?? p.id;
const multi = (p: Provider) => p.capabilities.includes("accounts");

const version = (p: Provider) => p.version.split(" ")[0] || "instalado";

const summary = (p: Provider) => {
  if (!p.installed) return "No instalado";
  if (p.enabled === false) return "Desactivado";
  if (p.check_error === "version") return "No se pudo ejecutar el proveedor";
  if (p.check_error === "session") return "No se pudo comprobar la sesión";
  if (p.logged_in === undefined || !p.capabilities.includes("login")) return "Instalado";
  return p.logged_in ? `Con sesión${p.account ? ` · ${p.account}` : ""}` : "Sin sesión";
};

// Only remember process IDs when switching providers. Credentials stay out of storage.
const ProviderLogin = lazy(() => import("./provider-login"));
const activeJobs = new Map<string, string>();

// ProviderDetail shows the state of one harness on a node and signs in or
// updates it there.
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
    refetchInterval: (q) => q.state.data?.done ? false : q.state.data?.interactive ? 250 : 1000,
  });
  useEffect(() => {
    if (state.data?.done) {
      if (activeJobs.get(key) === job) activeJobs.delete(key);
      qc.invalidateQueries({ queryKey: qk.node() });
      qc.invalidateQueries({ queryKey: qk.providers(node) });
    }
  }, [state.data?.done, job, key, node, qc]);
  const refresh = useMutation({
    mutationFn: () => api.refreshProviders(node),
    onSuccess: (providers) => {
      qc.setQueryData(qk.providers(node), providers);
      qc.invalidateQueries({ queryKey: qk.node() });
    },
  });
  const busy = refresh.isPending || start.isPending || (!!job && !state.data?.done);
  const can = (action: string) => p.capabilities.includes(action);
  const checking = refresh.isPending;
  const login = state.data?.kind === "login" && !state.data.done;
  return (
    <div className="min-w-0 space-y-4 p-4">
      <div className="flex items-center gap-3">
        <ProviderIcon driver={p.id} />
        <h3 className="text-lg font-semibold">{p.name}</h3>
        {p.installed && <span className="ml-auto font-mono text-xs text-slate-500 dark:text-muted">{version(p)}</span>}
      </div>
      {multi(p) && <AccountForm key={p.id + (p.home ?? "")} node={node} provider={p} />}
      <dl className="divide-y divide-slate-200 text-sm dark:divide-border">
        <Row label="Estado" value={summary(p)} />
        <Row label="Modelos" value={p.models?.length ? p.models.map((m) => m.name).join(", ") : "—"} />
        <Row label="Uso" value={p.capabilities.includes("usage") ? "Informa de sus límites" : "No informa de sus límites"} />
      </dl>
      <div className="flex flex-wrap gap-2">
        {can("install") && <Button disabled={busy} onClick={() => start.mutate("install")}>{p.installed ? "Reparar" : "Instalar"}</Button>}
        {can("login") && !p.logged_in && <Button disabled={busy} onClick={() => start.mutate("login")}>Iniciar sesión</Button>}
        {can("update") && <Button variant="ghost" disabled={busy} onClick={() => start.mutate("update")}>Actualizar</Button>}
        <Button variant="ghost" disabled={busy} onClick={() => refresh.mutate()}>{checking ? "Comprobando…" : p.check_error ? "Reintentar" : "Comprobar estado"}</Button>
      </div>
      {login && driver(p) === "codex" && <p className="text-sm">Abre el enlace e introduce el código de dispositivo en el navegador.</p>}
      <ErrorText error={start.error ?? state.error ?? refresh.error} />
      {job && state.error && <Button variant="ghost" onClick={dismiss}>Dejar de consultar el proceso</Button>}
      {job && state.data && (
        <div className="rounded-md bg-slate-100 p-2 dark:bg-raised">
          <p className="mb-1 flex items-center gap-2 text-xs font-medium">{{ login: "Inicio de sesión", update: "Actualización", install: "Instalación" }[state.data.kind]} · {state.data.done ? (state.data.error ? `terminó con error (${state.data.error})` : "terminado") : "en curso…"}
            {state.data.done && <button type="button" className="ml-auto text-slate-500" onClick={dismiss}>Cerrar</button>}</p>
          {state.data.interactive && !state.data.done && (
            <Suspense fallback={<p>Abriendo el inicio de sesión…</p>}>
              <ProviderLogin key={job} node={node} id={job} output={state.data.output} />
            </Suspense>
          )}
          {!state.data.interactive && (state.data.output || !state.data.done) && (
            <pre className="max-h-48 overflow-auto whitespace-pre-wrap break-all font-mono text-xs"><Linkify text={state.data.output || "Esperando salida…"} linkLabel={p.capabilities.includes("login_code") && state.data.kind === "login" && !state.data.done ? `Abrir ${p.name} en el navegador` : undefined} /></pre>
          )}
          {!state.data.done && p.capabilities.includes("login_code") && state.data.kind === "login" && state.data.accepts_code !== undefined && (
            <LoginCodeForm key={job} node={node} id={job} providerName={p.driver_name || p.name} acceptsCode={state.data.accepts_code} />
          )}
        </div>
      )}
    </div>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="grid gap-1 py-2 sm:grid-cols-[8rem_1fr]">
      <dt className="font-medium">{label}</dt>
      <dd className="text-slate-600 dark:text-muted">{value}</dd>
    </div>
  );
}

function LoginCodeForm({ node, id, providerName, acceptsCode }: { node: string; id: string; providerName: string; acceptsCode: boolean }) {
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<unknown>();
  if (sent) return <p role="status" className="mt-2 text-sm">Código enviado. Esperando la confirmación de {providerName}…</p>;
  if (!acceptsCode) return <ErrorText error={error} />;
  return (
    <form className="mt-3 space-y-2" onSubmit={async (event) => {
      event.preventDefault();
      const form = event.currentTarget;
      const code = String(new FormData(form).get("code") ?? "").trim();
      if (!code || sending) return;
      setSending(true);
      setError(undefined);
      try {
        await api.submitLoginCode(node, id, code);
        form.reset();
        setSent(true);
      } catch (error) {
        setError(error);
      } finally {
        setSending(false);
      }
    }}>
      <label className="block space-y-1 text-sm">
        <span>Código de autorización</span>
        <Input name="code" type="password" autoComplete="off" autoCapitalize="none" spellCheck={false} maxLength={2048} required />
      </label>
      <p className="text-sm">Abre el enlace de {providerName}. Si te muestra un código, pégalo aquí.</p>
      <Button type="submit" disabled={sending}>Confirmar código</Button>
      <ErrorText error={error} />
    </form>
  );
}

// Linkify makes the URLs a login prints clickable.
function Linkify({ text, linkLabel }: { text: string; linkLabel?: string }) {
  return <>{text.split(/(https?:\/\/\S+)/g).map((part, i) => (/^https?:\/\//.test(part) ? <a key={i} href={part} target="_blank" rel="noreferrer" className="text-blue-600 underline dark:text-accent-text">{linkLabel ?? part}</a> : part))}</>;
}

// AddAccount signs a harness in a second time with its own configuration directory.
function AddAccount({ node, providers, onAdded }: { node: string; providers: Provider[]; onAdded: (id: string) => void }) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState("");
  const selectedProvider = providers.find((p) => p.id === selected) ?? providers[0];
  const drv = selectedProvider?.id ?? "";
  const [name, setName] = useState("");
  const [home, setHome] = useState("");
  const add = useAddAccount(node, { driver: drv, name, home }, {
    onSuccess: (a) => {
      qc.invalidateQueries({ queryKey: qk.providers() });
      qc.invalidateQueries({ queryKey: qk.node() });
      setOpen(false); setName(""); setHome("");
      onAdded(a.id);
    },
  });
  const accounts = useNodeDefault(node, (d) => d.accounts, "");
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "cuenta";
  if (!selectedProvider) return null;
  if (!open) return <Button variant="ghost" onClick={() => setOpen(true)}>Añadir cuenta</Button>;
  return (
    <form className="space-y-2 rounded-xl border border-slate-200 p-4 dark:border-border" onSubmit={(e) => { e.preventDefault(); if (name.trim()) add.mutate(); }}>
      <div className="flex flex-wrap gap-2">
        <Select className="w-44" value={drv} onChange={setSelected} options={providers.map((p) => ({ value: p.id, label: p.driver_name || p.name }))} />
        <Input className="min-w-40 flex-1" placeholder="Nombre visible (p. ej. Trabajo)" value={name} onChange={(e) => setName(e.target.value)} required />
      </div>
      <Input placeholder={accounts ? `${accounts}/${drv}-${slug}` : selectedProvider.config_env ?? ""} aria-label={`Carpeta de configuración (${selectedProvider.config_env ?? ""})`} value={home} onChange={(e) => setHome(e.target.value)} />
      <div className="flex gap-2">
        <Button type="submit" disabled={add.isPending}>Añadir</Button>
        <Button type="button" variant="ghost" onClick={() => setOpen(false)}>Cancelar</Button>
      </div>
      <ErrorText error={add.error} />
    </form>
  );
}

// AccountForm edits the display name and configuration directory of one
// account and removes it when it is not the default one.
function AccountForm({ node, provider: p }: { node: string; provider: Provider }) {
  const qc = useQueryClient();
  const extra = p.id !== driver(p);
  const [name, setName] = useState(p.name === p.driver_name && !extra ? "" : p.name);
  const [home, setHome] = useState(p.home ?? "");
  const harnessHome = p.default_home ?? "";
  const done = () => { qc.invalidateQueries({ queryKey: qk.providers() }); qc.invalidateQueries({ queryKey: qk.node() }); };
  const snapshot = () => qc.getQueryData<Provider[]>(qk.providers(node));
  const save = useUpdateAccount(node, p.id, { name, home }, {
    onMutate: async () => {
      await qc.cancelQueries({ queryKey: qk.providers(node) });
      const previous = snapshot();
      if (previous) qc.setQueryData<Provider[]>(qk.providers(node), previous.map((x) => (x.id === p.id ? { ...x, name, home } : x)));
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
  return (
    <form className="space-y-2" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
      <label className="block space-y-1 text-sm">
        <span>Nombre visible</span>
        <Input value={name} onChange={(e) => setName(e.target.value)} placeholder={extra ? "" : p.driver_name} required={extra} />
      </label>
      <label className="block space-y-1 text-sm">
        <span>Carpeta de configuración{p.config_env && ` (${p.config_env})`}</span>
        <Input value={home} onChange={(e) => setHome(e.target.value)} placeholder={extra ? "" : harnessHome} required={extra} />
        {!extra && <span className="block text-xs text-slate-500 dark:text-muted">Skills, comandos, sesiones externas y uso se leen de esta carpeta.</span>}
      </label>
      <div className="flex gap-2">
        <Button type="submit" disabled={save.isPending}>Guardar</Button>
        {extra && <Button type="button" variant="ghost" disabled={remove.isPending} onClick={() => remove.mutate()}>Eliminar cuenta</Button>}
      </div>
      <ErrorText error={save.error ?? remove.error} />
    </form>
  );
}
