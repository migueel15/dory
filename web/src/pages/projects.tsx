import { ArrowLeft,ArrowUp,Desktop,DownloadSimple,FolderSimple,GitBranch,House,LockSimple,MagnifyingGlass,Plus,WarningCircle,X } from "@phosphor-icons/react";
import { useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useEffect,useRef,useState,type ReactNode } from "react";
import { api,repoName,type Project } from "../api/client";
import type { RegisterProjectInput,RegisterProjectResult } from "../api/projects";
import { useMesh,useNode,useNodeSettings,useProjects,useRepositories,useRepositoryLocations } from "../api/queries/hooks";
import { qk } from "../api/queries/keys";
import { useFolders,useGithubRepos,useRegisterProject,useSaveProject } from "../api/queries/projects";
import { ProjectIcon } from "../components/project-icon";
import { Button,ErrorText,Input,Label,Modal,PageHeader,Select } from "../components/ui";
import { DictationField } from "../features/composer/dictation-field";
import { useDictationInProgress } from "../features/composer/local-dictation";
import { setProject } from "../project";

const slugify = (s: string) => s.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

const row = "flex w-full min-h-11 sm:min-h-0 items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-slate-100 dark:hover:bg-raised";

const joinPath = (base: string, name: string) => `${base.replace(/[\\/]+$/, "")}/${name}`;
const repoLeaf = (name: string) => name.split("/").filter(Boolean).pop() ?? name;

// directRemote reads a pasted URL or "owner/repo" as something to clone.
function directRemote(value: string): RepoChoice | undefined {
  const v = value.trim().replace(/\/+$/, "");
  if (!v) return;
  if (/^[\w.-]+\/[\w.-]+$/.test(v)) {
    const owner = v.replace(/\.git$/i, "");
    return { owner, remote: `https://github.com/${owner}.git`, name: repoLeaf(owner) };
  }
  if (/^(https?:\/\/|git@|ssh:\/\/|git:\/\/)/i.test(v) && /github\.com[:/]/i.test(v)) {
    const owner = repoName(v);
    if (owner.includes("/")) return { owner, remote: v, name: repoLeaf(owner) };
  }
}

type RepoChoice = { owner: string; remote: string; name: string };
type RegisterBody = RegisterProjectInput;
type Phase =
  | { kind: "cloning"; name: string; body: RegisterBody }
  | { kind: "clone-error"; name: string; body: RegisterBody }
  | { kind: "local-check" }
  | { kind: "local-busy"; name: string; body: RegisterBody }
  | { kind: "local-existing"; project: string; name: string }
  | { kind: "local-not-git"; path: string; name: string }
  | { kind: "local-error"; name?: string; body?: RegisterBody };

// useAllEnvironments lists this node, as "local", and its peers.
export function useAllEnvironments() {
  const node = useNode();
  const mesh = useMesh();
  return [
    ...(node.data ? [{ id: "local", node: node.data.node.id, name: node.data.node.name, online: true }] : []),
    ...(mesh.data?.peers ?? []).filter((p) => !p.revoked).map((p) => ({ id: p.id, node: p.id, name: p.name, online: p.connected })),
  ];
}

// FolderPicker browses the folders of an environment until one is chosen.
export function FolderPicker({ env, dir, onDir, onBack, onPick, footer = true }: { env: { id: string; name: string }; dir: string; onDir: (dir: string) => void; onBack?: () => void; onPick: (path: string) => void; footer?: boolean }) {
  const folders = useFolders(env.id, dir, false);
  const home = folders.data?.home;
  const current = folders.data?.path ?? dir;
  const pretty = current && home ? (current === home ? "~" : current.startsWith(home + "/") ? `~${current.slice(home.length)}` : current) : current;
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-0.5 text-slate-500 dark:text-muted">
        {onBack && <button type="button" title="Volver" aria-label="Volver" className="grid size-8 place-items-center rounded-md hover:bg-slate-100 dark:hover:bg-raised" onClick={onBack}><ArrowLeft className="size-4" /></button>}
        <button type="button" title="Inicio" aria-label="Inicio" className="grid size-8 place-items-center rounded-md hover:bg-slate-100 dark:hover:bg-raised" onClick={() => onDir(folders.data?.home ?? "")}><House className="size-4" /></button>
        <button type="button" title="Subir" aria-label="Subir" disabled={!folders.data?.parent} className="grid size-8 place-items-center rounded-md hover:bg-slate-100 disabled:opacity-40 dark:hover:bg-raised" onClick={() => onDir(folders.data!.parent)}><ArrowUp className="size-4" /></button>
        <span className="min-w-0 flex-1 truncate px-1 font-mono text-xs" title={current}>{pretty || "~"}</span>
      </div>
      <ErrorText error={folders.error} />
      <div className="max-h-[240px] overflow-auto rounded-md border border-slate-200 p-1 dark:border-border">
        {(folders.data?.folders ?? []).map((f) => (
          <div key={f.path} className="flex items-center gap-1">
            <button type="button" onClick={() => onDir(f.path)} className={`${row} min-w-0 flex-1`}>
              {f.git ? <GitBranch className="size-4 shrink-0 text-emerald-600" /> : <FolderSimple className="size-4 shrink-0 text-slate-400" />}
              <span className="truncate">{f.name}</span>
            </button>
            <button type="button" className="shrink-0 rounded px-1.5 py-1 text-xs text-accent hover:bg-accent/10" onClick={() => onPick(f.path)}>Elegir</button>
          </div>
        ))}
        {folders.isSuccess && folders.data.folders.length === 0 && <p className="px-2 py-3 text-sm text-slate-500 dark:text-muted">No hay carpetas aquí.</p>}
      </div>
      {footer && <div className="flex justify-end"><Button variant="ghost" disabled={!folders.data} onClick={() => folders.data && onPick(folders.data.path)}>Usar esta carpeta</Button></div>}
    </div>
  );
}

// NewProject registers a checkout of this node, either cloning a GitHub
// repository or taking a folder that is already local.
export function NewProject({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  const allRepos = useRepositories();
  const envs = useAllEnvironments();
  const [envId, setEnvId] = useState("local");
  const env = envs.find((e) => e.id === envId) ?? envs[0];
  const node = env?.id ?? "local";
  const [tab, setTab] = useState<"github" | "local">("github");
  const [query, setQuery] = useState("");
  const [choice, setChoice] = useState<RepoChoice>();
  const [destRoot, setDestRoot] = useState<string>();
  const [choosingDest, setChoosingDest] = useState(false);
  const [dir, setDir] = useState("");
  const [phase, setPhase] = useState<Phase | null>(null);
  const abort = useRef<AbortController | null>(null);

  const github = useGithubRepos(node);
  const settings = useNodeSettings(node, { enabled: !!env });
  const folders = useFolders(node, dir, false);
  const register = useRegisterProject(node);

  useEffect(() => {
    setQuery("");
    setChoice(undefined);
    setDestRoot(undefined);
    setChoosingDest(false);
    setDir("");
    setPhase(null);
  }, [node]);

  const root = destRoot ?? ((settings.data?.projects.root ?? "").trim() || "~/repos");
  const dest = choice ? joinPath(root, choice.name) : root;
  const known = new Set((allRepos.data ?? []).map((r) => repoName(r.remote_url).toLowerCase()));
  const text = query.trim().toLowerCase();
  const listed = text ? (github.data?.repos ?? []).filter((r) => r.name_with_owner.toLowerCase().includes(text)) : github.data?.repos ?? [];
  const direct = directRemote(query);
  const showDirect = !!direct && !(github.data?.repos ?? []).some((r) => r.name_with_owner.toLowerCase() === direct.owner.toLowerCase());

  const finish = (res: RegisterProjectResult) => {
    qc.invalidateQueries({ queryKey: qk.projects() });
    qc.invalidateQueries({ queryKey: qk.repositories() });
    qc.invalidateQueries({ queryKey: qk.repositoryLocations() });
    setProject(res.project.id);
    onClose();
  };

  const run = (body: RegisterBody, name: string, kind: "clone" | "local") => {
    const controller = kind === "clone" ? new AbortController() : undefined;
    abort.current = controller ?? null;
    setPhase(kind === "clone" ? { kind: "cloning", name, body } : { kind: "local-busy", name, body });
    register.mutate({ body, signal: controller?.signal }, {
      onSuccess: finish,
      onError: () => {
        if (controller?.signal.aborted) { setPhase(null); return; }
        setPhase(kind === "clone" ? { kind: "clone-error", name, body } : { kind: "local-error", name, body });
      },
    });
  };

  const cancelClone = () => {
    abort.current?.abort();
    abort.current = null;
    setPhase(null);
  };

  const clone = () => {
    if (choice) run({ remote_url: choice.remote, path: joinPath(root, choice.name) }, choice.name, "clone");
  };

  const chooseLocal = async (path: string) => {
    setPhase({ kind: "local-check" });
    try {
      const c = await api.checkout(node, path);
      const name = c.name || path.split("/").filter(Boolean).pop() || "proyecto";
      const existing = c.remote ? allRepos.data?.find((r) => repoName(r.remote_url).toLowerCase() === repoName(c.remote).toLowerCase()) : undefined;
      if (!c.git) { setPhase({ kind: "local-not-git", path, name }); return; }
      if (existing) { setPhase({ kind: "local-existing", project: existing.project_id, name }); return; }
      run({ path }, name, "local");
    } catch {
      setPhase({ kind: "local-error" });
    }
  };

  const pickEnvironment = (id: string) => { setEnvId(id); setPhase(null); };

  return (
    <ProjectDialog title="Nuevo proyecto" onClose={onClose}>
      {phase ? (
        <PhaseView phase={phase} onBack={() => setPhase(null)} onCancel={cancelClone}
          onRetry={(body, name, kind) => run(body, name, kind)} onOpenProject={(id) => { setProject(id); onClose(); }} />
      ) : (
        <>
          <div className="flex items-center gap-2 px-4 pt-4">
            <h2 className="min-w-0 flex-1 text-base font-semibold">Nuevo proyecto</h2>
            {envs.length > 1 && (
              <Select plain className="w-auto max-w-[10rem]" value={node} onChange={pickEnvironment}
                options={envs.map((e) => ({ value: e.id, label: e.name, disabled: !e.online }))} />
            )}
            <button type="button" aria-label="Cerrar" onClick={onClose} className="grid size-8 shrink-0 place-items-center rounded-md text-slate-500 hover:bg-slate-100 hover:text-slate-900 dark:text-muted dark:hover:bg-raised dark:hover:text-white">
              <X className="size-4" />
            </button>
          </div>
          <div className="mx-4 mt-3 grid grid-cols-2 gap-1 rounded-lg bg-slate-100 p-1 dark:bg-raised">
            {([["github", "Clonar de GitHub"], ["local", "Carpeta local"]] as const).map(([value, label]) => (
              <button key={value} type="button" onClick={() => { setTab(value); setChoosingDest(false); }}
                className={`h-8 rounded-md text-[13px] font-medium transition-colors ${tab === value ? "bg-white text-slate-900 shadow-sm dark:bg-surface dark:text-white" : "text-slate-500 dark:text-muted"}`}>
                {label}
              </button>
            ))}
          </div>
          <div className="px-4 py-4">
            {tab === "github" ? (
              choosingDest ? (
                <FolderPicker env={{ id: node, name: env?.name ?? "este entorno" }} dir={dir} onDir={setDir} onPick={(path) => { setDestRoot(path); setChoosingDest(false); }} footer={false} />
              ) : (
                <>
                  <div className="flex h-9 items-center gap-2 rounded-md border border-slate-300 bg-white px-2.5 dark:border-border-strong dark:bg-surface">
                    <MagnifyingGlass className="size-4 shrink-0 text-slate-400" />
                    <input value={query} onChange={(e) => { setQuery(e.target.value); setChoice(undefined); }} placeholder="Buscar o pegar URL"
                      aria-label="Buscar o pegar URL" className="min-w-0 flex-1 bg-transparent text-sm outline-none" />
                  </div>
                  <div className="mt-2.5 max-h-[240px] overflow-auto">
                    {showDirect && direct && (
                      <button type="button" onClick={() => setChoice(direct)} className={`${row} ${choice?.remote === direct.remote ? "bg-accent/10" : ""}`}>
                        <DownloadSimple className="size-4 shrink-0 text-slate-400" />
                        <span className="min-w-0 flex-1 truncate">Clonar {direct.owner}</span>
                      </button>
                    )}
                    {listed.map((r) => (
                      <button key={r.name_with_owner} type="button" onClick={() => setChoice({ owner: r.name_with_owner, remote: r.url, name: repoLeaf(r.name_with_owner) })}
                        className={`${row} ${choice?.owner === r.name_with_owner ? "bg-accent/10" : ""}`}>
                        {r.is_private ? <LockSimple className="size-4 shrink-0 text-slate-400" /> : <FolderSimple className="size-4 shrink-0 text-slate-400" />}
                        <span className="min-w-0 flex-1 truncate">{repoLeaf(r.name_with_owner)}</span>
                        {known.has(r.name_with_owner.toLowerCase()) && <em className="shrink-0 text-[11px] not-italic text-slate-400">Ya en Dory</em>}
                      </button>
                    ))}
                    {github.isSuccess && listed.length === 0 && !showDirect && <p className="px-2 py-3 text-sm text-slate-500 dark:text-muted">No hay repositorios que coincidan.</p>}
                  </div>
                  <ErrorText error={github.error} />
                  <div className="mt-3.5 flex items-center gap-2 text-[13px]">
                    <FolderSimple className="size-4 shrink-0 text-slate-400" />
                    <span className="min-w-0 flex-1 truncate text-slate-500 dark:text-muted" title={dest}>{dest}</span>
                    <button type="button" className="shrink-0 font-medium text-accent" onClick={() => { setDir(""); setChoosingDest(true); }}>Cambiar</button>
                  </div>
                </>
              )
            ) : (
              <FolderPicker env={{ id: node, name: env?.name ?? "este entorno" }} dir={dir} onDir={setDir} onPick={chooseLocal} footer={false} />
            )}
          </div>
          {tab === "local" ? (
            <div className="flex justify-end gap-2 px-4 pb-4 pt-3">
              <Button variant="ghost" onClick={onClose}>Cancelar</Button>
              <Button disabled={!folders.data} onClick={() => folders.data && chooseLocal(folders.data.path)}>Usar esta carpeta</Button>
            </div>
          ) : choosingDest ? (
            <div className="flex justify-end gap-2 px-4 pb-4 pt-3">
              <Button variant="ghost" onClick={() => setChoosingDest(false)}>Volver</Button>
              <Button disabled={!folders.data} onClick={() => { if (folders.data) { setDestRoot(folders.data.path); setChoosingDest(false); } }}>Usar esta carpeta</Button>
            </div>
          ) : (
            <div className="flex justify-end gap-2 px-4 pb-4 pt-3">
              <Button variant="ghost" onClick={onClose}>Cancelar</Button>
              <Button disabled={!choice} onClick={clone}>Clonar</Button>
            </div>
          )}
        </>
      )}
    </ProjectDialog>
  );
}

// ProjectDialog is the compact shell of the new-project flow: 460px, no extra chrome.
function ProjectDialog({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const close = useRef(onClose);
  useEffect(() => { close.current = onClose; }, [onClose]);
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopImmediatePropagation();
      close.current();
    };
    window.addEventListener("keydown", onKey, { capture: true });
    return () => window.removeEventListener("keydown", onKey, { capture: true });
  }, []);
  const startedOnBackdrop = useRef(false);
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-2 sm:p-4"
      onMouseDown={(e) => { startedOnBackdrop.current = e.target === e.currentTarget; }}
      onClick={(e) => { if (startedOnBackdrop.current && e.target === e.currentTarget) onClose(); }}>
      <div role="dialog" aria-modal="true" aria-label={title} onClick={(e) => e.stopPropagation()}
        className="max-h-full w-full max-w-[460px] overflow-auto rounded-lg border border-slate-200 bg-white shadow-xl dark:border-border dark:bg-surface">
        {children}
      </div>
    </div>
  );
}

// PhaseView holds the transient states of the flow: cloning, warnings and errors.
function PhaseView({ phase, onBack, onCancel, onRetry, onOpenProject }: {
  phase: Phase; onBack: () => void; onCancel: () => void;
  onRetry: (body: RegisterBody, name: string, kind: "clone" | "local") => void; onOpenProject: (id: string) => void;
}) {
  if (phase.kind === "cloning") {
    return (
      <>
        <CenterView tone="accent" icon={<DownloadSimple className="size-5" />} title={phase.name} text="Clonando repositorio…" />
        <div className="mx-auto mt-5 h-1 max-w-[260px] overflow-hidden rounded-full bg-slate-200 dark:bg-raised"><span className="clone-bar block h-full w-[45%] rounded-full bg-accent" /></div>
        <div className="flex justify-center px-4 pb-4 pt-5"><Button variant="ghost" onClick={onCancel}>Cancelar</Button></div>
      </>
    );
  }
  if (phase.kind === "clone-error") {
    return (
      <>
        <CenterView tone="danger" icon={<WarningCircle className="size-5" />} title="No se pudo clonar el repositorio" text="Comprueba tu conexión o el acceso al repositorio." />
        <div className="flex justify-center gap-2 px-4 pb-4 pt-5">
          <Button variant="ghost" onClick={onBack}>Volver</Button>
          <Button onClick={() => onRetry(phase.body, phase.name, "clone")}>Reintentar</Button>
        </div>
      </>
    );
  }
  if (phase.kind === "local-check") {
    return (
      <>
        <CenterView tone="neutral" icon={<span className="size-5 animate-spin rounded-full border-2 border-current border-t-transparent" />} title="Comprobando la carpeta…" />
        <div className="flex justify-center px-4 pb-4 pt-5"><Button variant="ghost" onClick={onBack}>Cancelar</Button></div>
      </>
    );
  }
  if (phase.kind === "local-busy") {
    return (
      <>
        <CenterView tone="accent" icon={<span className="size-5 animate-spin rounded-full border-2 border-current border-t-transparent" />} title={phase.name} text="Creando proyecto…" />
        <div className="h-4" />
      </>
    );
  }
  if (phase.kind === "local-existing") {
    return (
      <>
        <CenterView tone="warning" icon={<WarningCircle className="size-5" />} title="Esta carpeta ya está en Dory" text="¿Quieres abrir el proyecto existente?" />
        <div className="flex justify-center gap-2 px-4 pb-4 pt-5">
          <Button variant="ghost" onClick={onBack}>Volver</Button>
          <Button onClick={() => onOpenProject(phase.project)}>Abrir proyecto</Button>
        </div>
      </>
    );
  }
  if (phase.kind === "local-not-git") {
    return (
      <>
        <CenterView tone="warning" icon={<WarningCircle className="size-5" />} title="Esta carpeta no es un repositorio Git" text="Puedes crear el proyecto igualmente, pero no tendrá historial de Git." />
        <div className="flex justify-center gap-2 px-4 pb-4 pt-5">
          <Button variant="ghost" onClick={onBack}>Volver</Button>
          <Button onClick={() => onRetry({ path: phase.path }, phase.name, "local")}>Crear igualmente</Button>
        </div>
      </>
    );
  }
  return (
    <>
      <CenterView tone="danger" icon={<WarningCircle className="size-5" />} title="No se pudo añadir la carpeta" text="Comprueba que la carpeta existe y que tienes acceso a ella." />
      <div className="flex justify-center gap-2 px-4 pb-4 pt-5">
        <Button variant="ghost" onClick={onBack}>Volver</Button>
        {phase.body && <Button onClick={() => onRetry(phase.body!, phase.name ?? "proyecto", "local")}>Reintentar</Button>}
      </div>
    </>
  );
}

function CenterView({ tone, icon, title, text }: { tone: "accent" | "warning" | "danger" | "neutral"; icon: ReactNode; title: string; text?: string }) {
  const tones = {
    accent: "bg-accent/15 text-accent",
    warning: "bg-amber-500/15 text-amber-600 dark:text-amber-400",
    danger: "bg-red-500/15 text-red-600 dark:text-red-400",
    neutral: "bg-slate-100 text-slate-500 dark:bg-raised dark:text-muted",
  };
  return (
    <div className="px-5 pb-2 pt-8 text-center">
      <span className={`mx-auto grid size-10 place-items-center rounded-full ${tones[tone]}`}>{icon}</span>
      <h3 className="mt-3 text-[15px] font-semibold">{title}</h3>
      {text && <p className="mt-1 text-[13px] text-slate-500 dark:text-muted">{text}</p>}
    </div>
  );
}

// useEnvironments names, by repository id, the environments that keep it and where.
function useEnvironments() {
  const node = useNode();
  const mesh = useMesh();
  const locations = useRepositoryLocations();
  const name = (id: string) => id === node.data?.node.id ? node.data.node.name : mesh.data?.peers.find((p) => p.id === id)?.name ?? id.slice(0, 8);
  return (repoId: string) => (locations.data ?? []).filter((l) => l.repository_id === repoId).map((l) => ({ node: l.node_id, name: name(l.node_id), path: l.path }));
}

// Projects lists the projects and creates new ones.
export function Projects() {
  const projects = useProjects();
  const repos = useRepositories();
  const envs = useEnvironments();
  const [adding, setAdding] = useState(false);
  return (
    <div className="space-y-3">
      <PageHeader title="Proyectos"><Button onClick={() => setAdding(true)}><Plus weight="regular" className="size-4" />Nuevo proyecto</Button></PageHeader>
      <ErrorText error={projects.error} />
      <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
        {(projects.data ?? []).map((p) => (
          <Link key={p.id} to="/projects/$id" params={{ id: p.id }} className="rounded-lg border border-slate-200 bg-white p-3 hover:border-slate-400 dark:border-border dark:bg-surface">
            <p className="flex items-center gap-2 font-medium"><ProjectIcon project={p} />{p.name}</p>
            {p.description && <p className="mt-1 line-clamp-2 text-sm text-slate-500 dark:text-muted">{p.description}</p>}
            <p className="mt-2 font-mono text-xs text-slate-500">{(repos.data ?? []).filter((r) => r.project_id === p.id).map((r) => repoName(r.remote_url)).join(", ") || "sin repositorio"}</p>
            {(() => { const names = [...new Set((repos.data ?? []).filter((r) => r.project_id === p.id).flatMap((r) => envs(r.id).map((e) => e.name)))]; return names.length > 0 && <p className="mt-1 flex items-center gap-1 text-xs text-slate-500"><Desktop className="size-3.5" />{names.join(", ")}</p>; })()}
          </Link>
        ))}
      </div>
      {projects.isSuccess && projects.data.length === 0 && <p className="text-sm text-slate-500 dark:text-muted">Crea tu primer proyecto y asócialo a un repositorio de Git.</p>}
      {adding && <NewProject onClose={() => setAdding(false)} />}
    </div>
  );
}

export function ProjectForm({ project, onClose }: { project?: Project; onClose: () => void }) {
  const qc = useQueryClient();
  const dictating = useDictationInProgress();
  const [name, setName] = useState(project?.name ?? "");
  const [slug, setSlug] = useState(project?.slug ?? "");
  const [description, setDescription] = useState(project?.description ?? "");
  const [remote, setRemote] = useState("");
  const [path, setPath] = useState("");
  const save = useSaveProject(project?.id, { name, slug: slug || slugify(name), description }, remote.trim(), path.trim(), {
    onSuccess: (p) => { qc.invalidateQueries({ queryKey: qk.projects() }); qc.invalidateQueries({ queryKey: qk.repositories() }); setProject(p.id); onClose(); },
  });
  return (
    <Modal title={project ? "Editar proyecto" : "Nuevo proyecto"} onClose={onClose}>
      <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); if (!dictating && name.trim()) save.mutate(); }}>
        <Label text="Nombre"><Input autoFocus value={name} onChange={(e) => setName(e.target.value)} /></Label>
        <Label text="Slug"><Input value={slug} onChange={(e) => setSlug(e.target.value)} placeholder="Se genera del nombre" /></Label>
        <DictationField label="Descripción" rows={2} value={description} onValue={setDescription} />
        {!project && <>
          <Label text="Repositorio (remoto de Git)"><Input value={remote} onChange={(e) => setRemote(e.target.value)} placeholder="git@github.com:usuario/repo.git" /></Label>
          <Label text="Ruta local en este nodo"><Input value={path} onChange={(e) => setPath(e.target.value)} placeholder="/home/usuario/repos/repo" /></Label>
        </>}
        <ErrorText error={save.error} />
        <Button disabled={dictating || !name.trim() || save.isPending}>Guardar</Button>
      </form>
    </Modal>
  );
}
