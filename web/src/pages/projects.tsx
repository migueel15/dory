import { ArrowLeft,ArrowUp,BookBookmark,Check,Desktop,DownloadSimple,FolderOpen,FolderSimple,GitBranch,GithubLogo,House,LockSimple,MagnifyingGlass,Plus,WarningCircle } from "@phosphor-icons/react";
import { Icon } from "../components/icon";
import { useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useEffect,useRef,useState,type ReactNode } from "react";
import { useTrash } from "../api/queries/maintenance";
import { ApiError,repoName,type Project } from "../api/client";
import type { RegisterProjectInput,RegisterProjectResult } from "../api/projects";
import { useMesh,useNode,useNodeSettings,useProjects,useRepositories,useRepositoryLocations,useProjectLocations } from "../api/queries/hooks";
import { qk } from "../api/queries/keys";
import { useFolders,useGithubRepos,useRegisterProject,useSaveProject } from "../api/queries/projects";
import { ProjectIcon } from "../components/project-icon";
import { Button,ErrorText,Input,Label,Modal,PageHeader,Select } from "../components/ui";
import { DictationField } from "../features/composer/dictation-field";
import { useDictationInProgress } from "../features/composer/local-dictation";
import { prettyFolderPath, splitDrivePath } from "../lib/folder-path";
import { setProject } from "../project";

const slugify = (s: string) => s.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

const row = "flex w-full min-h-11 sm:min-h-0 items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-slate-100 dark:hover:bg-raised";

const repoRow = `${row} aria-pressed:bg-blue-50 aria-pressed:font-medium aria-pressed:text-blue-900 dark:aria-pressed:bg-accent-subtle dark:aria-pressed:text-white`;
const pickerList = "max-h-[min(36dvh,17rem)] overflow-y-auto overscroll-contain rounded-md border border-slate-200 p-1 dark:border-border";
const pickerFooter = "flex flex-wrap justify-end gap-2";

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
  | { kind: "restore"; name: string; body: RegisterBody; source: "clone" | "local" }
  | { kind: "cloning"; name: string; body: RegisterBody }
  | { kind: "clone-error"; name: string; body: RegisterBody }
  | { kind: "local-busy"; name: string; body: RegisterBody }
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
  const [knownDrives, setKnownDrives] = useState<{ env: string; drives: string[] }>({ env: env.id, drives: [] });
  useEffect(() => {
    if (folders.data) setKnownDrives({ env: env.id, drives: folders.data.drives ?? [] });
  }, [env.id, folders.data]);
  const drives = folders.data ? (folders.data.drives ?? []) : (knownDrives.env === env.id ? knownDrives.drives : []);
  const home = folders.data?.home;
  const current = folders.data?.path ?? dir;
  const driveSplit = splitDrivePath(current, drives);
  const pretty = prettyFolderPath(current, home);
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-0.5 text-slate-500 dark:text-muted">
        {onBack && <button type="button" title="Volver" aria-label="Volver" className="grid size-8 place-items-center rounded-md hover:bg-slate-100 dark:hover:bg-raised" onClick={onBack}><Icon icon={ArrowLeft} className="size-4" /></button>}
        <button type="button" title="Inicio" aria-label="Inicio" className="grid size-8 place-items-center rounded-md hover:bg-slate-100 dark:hover:bg-raised" onClick={() => onDir(folders.data?.home ?? "")}><Icon icon={House} className="size-4" /></button>
        <button type="button" title="Subir" aria-label="Subir" disabled={!folders.data?.parent} className="grid size-8 place-items-center rounded-md hover:bg-slate-100 disabled:opacity-40 dark:hover:bg-raised" onClick={() => onDir(folders.data!.parent)}><Icon icon={ArrowUp} className="size-4" /></button>
        {driveSplit ? (
          <>
            <Select
              plain
              ariaLabel="Disco"
              placeholder={driveSplit.drive || "Disco"}
              className="w-auto shrink-0 [&>button]:h-8 [&>button]:min-h-0 [&>button]:px-1.5 [&>button]:font-mono [&>button]:text-xs"
              value={driveSplit.drive}
              onChange={onDir}
              options={drives.map((d) => ({ value: d, label: d }))}
            />
            {driveSplit.rest && <span className="min-w-0 flex-1 truncate pr-1 font-mono text-xs" title={current}>{driveSplit.rest}</span>}
          </>
        ) : (
          <span className="min-w-0 flex-1 truncate px-1 font-mono text-xs" title={current}>{pretty}</span>
        )}
      </div>
      <ErrorText error={folders.error} />
      <div className={pickerList}>
        {(folders.data?.folders ?? []).map((f) => (
          <div key={f.path} className="flex items-center gap-1 rounded-lg pr-1 hover:bg-slate-50 dark:hover:bg-raised">
            <button type="button" onClick={() => onDir(f.path)} className={`${row} min-w-0 flex-1`}>
              {f.git ? <Icon icon={GitBranch} className="size-4 shrink-0 text-emerald-600" /> : <Icon icon={FolderSimple} className="size-4 shrink-0 text-slate-400" />}
              <span className="truncate">{f.name}</span>
            </button>
            <Button type="button" variant="bare" className="shrink-0 text-xs" onClick={() => onPick(f.path)}>Elegir</Button>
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
export function NewProject({ onClose, onCreated, initialNode = "local" }: {
  onClose: () => void;
  onCreated?: (project: RegisterProjectResult["project"], node: string) => void;
  initialNode?: string;
}) {
  const qc = useQueryClient();
  const allRepos = useRepositories();
  const envs = useAllEnvironments();
  const [envId, setEnvId] = useState(initialNode);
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
  const trash = useTrash();
  const archived = new Set(trash.data?.items?.filter((item) => item.entity === "project").map((item) => item.id));
  const known = new Map((allRepos.data ?? []).map((r) => [
    repoName(r.remote_url).toLowerCase(), archived.has(r.project_id) ? "Archivado" : "Ya en Dory",
  ] as const));
  const text = query.trim().toLowerCase();
  const listed = text ? (github.data?.repos ?? []).filter((r) => r.name_with_owner.toLowerCase().includes(text)) : github.data?.repos ?? [];
  const direct = directRemote(query);
  const showDirect = !!direct && !(github.data?.repos ?? []).some((r) => r.name_with_owner.toLowerCase() === direct.owner.toLowerCase());

  const finish = (res: RegisterProjectResult) => {
    qc.invalidateQueries({ queryKey: ["trash"] });
    qc.invalidateQueries({ queryKey: qk.projects() });
    qc.invalidateQueries({ queryKey: qk.repositories() });
    qc.invalidateQueries({ queryKey: qk.repositoryLocations() });
    qc.invalidateQueries({ queryKey: qk.projectLocations() });
    if (onCreated) onCreated(res.project, node);
    else setProject(res.project.id);
    onClose();
  };

  const run = (body: RegisterBody, name: string, kind: "clone" | "local") => {
    const controller = kind === "clone" ? new AbortController() : undefined;
    abort.current = controller ?? null;
    setPhase(kind === "clone" ? { kind: "cloning", name, body } : { kind: "local-busy", name, body });
    register.mutate({ body, signal: controller?.signal }, {
      onSuccess: finish,
      onError: (error) => {
        if (controller?.signal.aborted) { setPhase(null); return; }
        if (error instanceof ApiError && error.params.reason === "project_archived" && typeof error.params.project_id === "string") {
          setPhase({
            kind: "restore", source: kind,
            name: typeof error.params.project_name === "string" ? error.params.project_name : name,
            body: { ...body, restore_project_id: error.params.project_id },
          });
          return;
        }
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

  const chooseLocal = (path: string) => run({ path }, path.split(/[/\\]/).filter(Boolean).pop() || "proyecto", "local");

  const pickEnvironment = (id: string) => { setEnvId(id); setPhase(null); };

  return (
    <Modal title="Nuevo proyecto" onClose={onClose}>
      {phase ? (
        <PhaseView phase={phase} onBack={() => setPhase(null)} onCancel={cancelClone}
          onRetry={(body, name, kind) => run(body, name, kind)} />
      ) : (
        <>
          {envs.length > 1 && (
            <Label text="Entorno">
              <Select value={node} onChange={pickEnvironment}
                options={envs.map((e) => ({ value: e.id, label: e.name, disabled: !e.online }))} />
            </Label>
          )}
          <div role="group" aria-label="Origen del proyecto" className="grid grid-cols-2 gap-0.5 rounded-md bg-slate-100 p-0.5 dark:bg-hover">
            {([["github", "Clonar de GitHub", GithubLogo], ["local", "Carpeta local", FolderOpen]] as const).map(([value, label, Icon]) => (
              <button key={value} type="button" aria-pressed={tab === value} onClick={() => { setTab(value); setChoosingDest(false); }}
                className="flex min-h-11 items-center justify-center gap-1.5 rounded px-1 py-1.5 text-xs font-medium text-slate-500 hover:text-slate-900 aria-pressed:bg-white aria-pressed:text-slate-900 aria-pressed:shadow-sm sm:min-h-0 sm:text-sm dark:text-muted dark:hover:text-white dark:aria-pressed:bg-raised dark:aria-pressed:text-white">
                <Icon weight="regular" className="size-4 shrink-0" />{label}
              </button>
            ))}
          </div>
          <div className="space-y-3">
            {choosingDest && <p className="text-sm font-medium">Elige la carpeta de destino</p>}
            {tab === "local" && <p className="text-sm text-slate-500 dark:text-muted">Elige una carpeta del equipo. Git es opcional.</p>}
            {tab === "github" ? (
              choosingDest ? (
                <FolderPicker env={{ id: node, name: env?.name ?? "este entorno" }} dir={dir} onDir={setDir} onPick={(path) => { setDestRoot(path); setChoosingDest(false); }} footer={false} />
              ) : (
                <>
                  <div className="relative">
                    <Icon icon={MagnifyingGlass} aria-hidden="true" className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-slate-400 dark:text-muted" />
                    <Input className="pl-8" type="search" value={query} onChange={(e) => { setQuery(e.target.value); setChoice(undefined); }}
                      placeholder="Buscar repositorio o pegar URL" aria-label="Buscar repositorio o pegar URL" />
                  </div>
                  <div className={pickerList} role="group" aria-label="Repositorios de GitHub">
                    {showDirect && direct && (
                      <button type="button" aria-pressed={choice?.remote === direct.remote} onClick={() => setChoice(direct)} className={repoRow}>
                        <Icon icon={DownloadSimple} className="size-4 shrink-0" />
                        <span className="min-w-0 flex-1 truncate">Clonar {direct.owner}</span>
                        {choice?.remote === direct.remote && <Icon icon={Check} className="size-4 shrink-0" />}
                      </button>
                    )}
                    {listed.map((r) => {
                      const selected = choice?.owner === r.name_with_owner;
                      const name = repoLeaf(r.name_with_owner);
                      return (
                        <button key={r.name_with_owner} type="button" aria-pressed={selected} title={r.name_with_owner} className={repoRow}
                          onClick={() => setChoice({ owner: r.name_with_owner, remote: r.url, name })}>
                          <Icon icon={BookBookmark} className="size-4 shrink-0 opacity-75" />
                          <span className="min-w-0 flex-1 truncate">
                            <span className="text-slate-500 dark:text-muted">{r.name_with_owner.slice(0, -name.length)}</span>
                            <span className="font-medium">{name}</span>
                          </span>
                          {r.is_private && <Icon icon={LockSimple} aria-label="Privado" className="size-3.5 shrink-0 text-slate-500 dark:text-muted" />}
                          {trash.data && known.has(r.name_with_owner.toLowerCase()) && <span className="shrink-0 rounded-md bg-slate-100 px-1.5 py-0.5 text-[11px] text-slate-600 dark:bg-white/10 dark:text-muted">{known.get(r.name_with_owner.toLowerCase())}</span>}
                          {selected && <Icon icon={Check} className="size-4 shrink-0" />}
                        </button>
                      );
                    })}
                    {!showDirect && !listed.length && (
                      <p role="status" className="px-3 py-6 text-center text-sm text-slate-500 dark:text-muted">
                        {github.isPending ? "Cargando repositorios…" : github.isError ? "Puedes pegar la URL de un repositorio." : "No se encontraron repositorios."}
                      </p>
                    )}
                  </div>
                  <ErrorText error={github.error} />
                  <div className="flex items-center gap-2 text-sm">
                    <Icon icon={FolderOpen} className="size-4 shrink-0 text-slate-500 dark:text-muted" />
                    <div className="min-w-0 flex-1">
                      <p className="text-xs text-slate-500 dark:text-muted">Carpeta de destino</p>
                      <p dir="rtl" className="truncate text-left font-mono text-[13px]" title={dest}><bdi dir="ltr">{dest}</bdi></p>
                    </div>
                    <Button type="button" variant="bare" className="shrink-0 text-xs" onClick={() => { setDir(""); setChoosingDest(true); }}>Cambiar</Button>
                  </div>
                </>
              )
            ) : (
              <FolderPicker env={{ id: node, name: env?.name ?? "este entorno" }} dir={dir} onDir={setDir} onPick={chooseLocal} footer={false} />
            )}
          </div>
          {tab === "local" ? (
            <div className={pickerFooter}>
              <Button variant="ghost" onClick={onClose}>Cancelar</Button>
              <Button disabled={!folders.data} onClick={() => folders.data && chooseLocal(folders.data.path)}>Usar esta carpeta</Button>
            </div>
          ) : choosingDest ? (
            <div className={pickerFooter}>
              <Button variant="ghost" onClick={() => setChoosingDest(false)}>Volver</Button>
              <Button disabled={!folders.data} onClick={() => { if (folders.data) { setDestRoot(folders.data.path); setChoosingDest(false); } }}>Usar esta carpeta</Button>
            </div>
          ) : (
            <div className={pickerFooter}>
              <Button variant="ghost" onClick={onClose}>Cancelar</Button>
              <Button disabled={!choice} onClick={clone}><Icon icon={DownloadSimple} className="size-4" />Clonar</Button>
            </div>
          )}
        </>
      )}
    </Modal>
  );
}

// PhaseView holds the transient states of the flow: cloning, warnings and errors.
function PhaseView({ phase, onBack, onCancel, onRetry }: {
  phase: Phase; onBack: () => void; onCancel: () => void;
  onRetry: (body: RegisterBody, name: string, kind: "clone" | "local") => void;
}) {
  if (phase.kind === "restore") {
    return (
      <>
        <CenterView tone="accent" icon={<Icon icon={FolderOpen} className="size-5" />} title="Proyecto archivado"
          text={`«${phase.name}» está en la papelera. Puedes restaurarlo con su historial${phase.source === "clone" ? " y clonar el repositorio si falta" : ""}.`} />
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onBack}>Cancelar</Button>
          <Button onClick={() => onRetry(phase.body, phase.name, phase.source)}>Restaurar y abrir</Button>
        </div>
      </>
    );
  }
  if (phase.kind === "cloning") {
    return (
      <>
        <CenterView tone="accent" icon={<Icon icon={DownloadSimple} className="size-5" />} title={phase.name} text="Clonando repositorio…" />
        <div className="mx-auto mt-5 h-1 max-w-[260px] overflow-hidden rounded-full bg-slate-200 dark:bg-raised"><span className="clone-bar block h-full w-[45%] rounded-full bg-accent" /></div>
        <div className="flex justify-end"><Button variant="ghost" onClick={onCancel}>Cancelar</Button></div>
      </>
    );
  }
  if (phase.kind === "clone-error") {
    return (
      <>
        <CenterView tone="danger" icon={<Icon icon={WarningCircle} className="size-5" />} title="No se pudo clonar el repositorio" text="Comprueba tu conexión o el acceso al repositorio." />
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onBack}>Volver</Button>
          <Button onClick={() => onRetry(phase.body, phase.name, "clone")}>Reintentar</Button>
        </div>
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
  return (
    <>
      <CenterView tone="danger" icon={<Icon icon={WarningCircle} className="size-5" />} title="No se pudo añadir la carpeta" text="Comprueba que la carpeta existe y que tienes acceso a ella." />
      <div className="flex justify-end gap-2">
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
    <div className="px-3 py-4 text-center">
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
  const folders = useProjectLocations();
  const name = (id: string) => id === node.data?.node.id ? node.data.node.name : mesh.data?.peers.find((p) => p.id === id)?.name ?? id.slice(0, 8);
  return (repoId: string, projectId?: string) => (projectId ? (folders.data ?? []).filter((l) => l.project_id === projectId) : (locations.data ?? []).filter((l) => l.repository_id === repoId)).map((l) => ({ node: l.node_id, name: name(l.node_id), path: l.path }));
}

// Projects lists the projects and creates new ones.
export function Projects() {
  const projects = useProjects();
  const repos = useRepositories();
  const envs = useEnvironments();
  const folders = useProjectLocations();
  const [adding, setAdding] = useState(false);
  return (
    <div className="space-y-3">
      <PageHeader title="Proyectos"><Button onClick={() => setAdding(true)}><Icon icon={Plus} className="size-4" />Nuevo proyecto</Button></PageHeader>
      <ErrorText error={projects.error} />
      <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
        {(projects.data ?? []).map((p) => (
          <Link key={p.id} to="/projects/$id" params={{ id: p.id }} className="rounded-lg border border-slate-200 bg-white p-3 hover:border-slate-400 dark:border-border dark:bg-surface">
            <p className="flex items-center gap-2 font-medium"><ProjectIcon project={p} />{p.name}</p>
            {p.description && <p className="mt-1 line-clamp-2 text-sm text-slate-500 dark:text-muted">{p.description}</p>}
            <p className="mt-2 font-mono text-xs text-slate-500">{(repos.data ?? []).filter((r) => r.project_id === p.id).map((r) => repoName(r.remote_url)).join(", ") || folders.data?.find((f) => f.project_id === p.id)?.path || "Sin carpeta"}</p>
            {(() => { const names = [...new Set((repos.data ?? []).filter((r) => r.project_id === p.id).flatMap((r) => envs(r.id)).concat(envs("", p.id)).map((e) => e.name))]; return names.length > 0 && <p className="mt-1 flex items-center gap-1 text-xs text-slate-500"><Icon icon={Desktop} className="size-3.5" />{names.join(", ")}</p>; })()}
          </Link>
        ))}
      </div>
      {projects.isSuccess && projects.data.length === 0 && <p className="text-sm text-slate-500 dark:text-muted">Elige una carpeta o clona un repositorio para crear tu primer proyecto.</p>}
      {adding && <NewProject onClose={() => setAdding(false)} />}
    </div>
  );
}

const BOARD_SCOPES = [
  { value: "mine", label: "Relacionadas conmigo (creadas o asignadas)" },
  { value: "mine_or_unassigned", label: "Mías y sin asignar" },
  { value: "all", label: "Todas" },
  { value: "none", label: "Ninguna" },
];

export function ProjectForm({ project, onClose }: { project?: Project; onClose: () => void }) {
  const qc = useQueryClient();
  const dictating = useDictationInProgress();
  const [name, setName] = useState(project?.name ?? "");
  const [slug, setSlug] = useState(project?.slug ?? "");
  const [description, setDescription] = useState(project?.description ?? "");
  const [boardScope, setBoardScope] = useState(project?.board_scope || "mine");
  const [remote, setRemote] = useState("");
  const [path, setPath] = useState("");
  const save = useSaveProject(project?.id, { name, slug: slug || slugify(name), description, board_scope: boardScope }, remote.trim(), path.trim(), {
    onSuccess: (p) => { qc.invalidateQueries({ queryKey: qk.projects() }); qc.invalidateQueries({ queryKey: qk.repositories() }); setProject(p.id); onClose(); },
  });
  return (
    <Modal title={project ? "Editar proyecto" : "Nuevo proyecto"} onClose={onClose}>
      <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); if (!dictating && name.trim()) save.mutate(); }}>
        <Label text="Nombre"><Input autoFocus value={name} onChange={(e) => setName(e.target.value)} /></Label>
        <Label text="Slug"><Input value={slug} onChange={(e) => setSlug(e.target.value)} placeholder="Se genera del nombre" /></Label>
        <DictationField label="Descripción" rows={2} value={description} onValue={setDescription} />
        <div className="block space-y-1 text-sm">
          <span className="text-slate-600 dark:text-text-secondary">Issues en el Kanban</span>
          <Select ariaLabel="Issues en el Kanban" value={boardScope} onChange={setBoardScope} options={BOARD_SCOPES} />
          <p className="mt-1 text-xs text-slate-500 dark:text-muted">Las tareas de Dory y las issues en las que ya trabajas aquí aparecen siempre. La sección de GitHub muestra todas.</p>
        </div>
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
