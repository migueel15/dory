import { ArrowSquareOut,DotsThree,FolderOpen,GithubLogo,Plus } from "@phosphor-icons/react";
import { Icon } from "../components/icon";
import { useQueryClient } from "@tanstack/react-query";
import { Link,useParams } from "@tanstack/react-router";
import { useState } from "react";
import { repoName,type Repository } from "../api/client";
import { useKanban,useRepositoryLocations,useProjectLocations } from "../api/queries/hooks";
import { qk } from "../api/queries/keys";
import { useArchiveProject,useCreateRepository,useOpenFolder,useProject,useProjectMemories,useProjectRepositories,useRepositoryPaths,useSetNodePath } from "../api/queries/projects";
import { askConfirm } from "../components/confirm";
import { ProjectIconPicker } from "../components/project-icon-picker";
import { Arrow,Button,Card,ErrorText,Input,Modal,pill } from "../components/ui";
import { useOutside } from "../features/composer/model-picker";
import { canOpenLocalFolder } from "../lib/folder-path";
import { useMobile } from "../lib/use-mobile";
import { setProject } from "../project";
import { FolderPicker,ProjectForm,useAllEnvironments } from "./projects";

const TASK_GROUPS = [
  { label: "Inbox", columns: ["inbox"] },
  { label: "Listas", columns: ["ready"] },
  { label: "En curso", columns: ["working", "needs_you", "in_review", "ready_to_merge"] },
  { label: "Hechas", columns: ["done"] },
];

// ProjectDetail shows a project: its look, repositories, the environments that
// keep each one and a summary of its tasks and memories.
export function ProjectDetail() {
  const { id } = useParams({ strict: false }) as { id: string };
  const qc = useQueryClient();
  const project = useProject(id);
  const repos = useProjectRepositories(id);
  const folders = useProjectLocations();
  const hasFolder = folders.data?.some((l) => l.project_id === id);
  const [editing, setEditing] = useState(false);
  const [remote, setRemote] = useState("");
  const [menu, setMenu] = useState(false);
  const menuBox = useOutside(menu, () => setMenu(false));
  const add = useCreateRepository(id, remote.trim(), {
    onSuccess: () => { setRemote(""); qc.invalidateQueries({ queryKey: qk.repositories() }); }
  });
  const archive = useArchiveProject(id, {
    onSuccess: () => { qc.invalidateQueries({ queryKey: qk.projects() }); history.back(); }
  });
  const p = project.data;
  const item = "block w-full rounded-md px-2 py-1.5 text-left text-sm hover:bg-slate-100 max-sm:min-h-11 dark:hover:bg-raised";
  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <Link to="/projects" className={pill}><Arrow back /> Proyectos</Link>
      <ErrorText error={project.error ?? repos.error ?? archive.error} />
      {p && <>
        <header className="flex items-center gap-3">
          <ProjectIconPicker project={p} />
          <div className="min-w-0 flex-1">
            <h1 className="truncate text-xl font-semibold">{p.name}</h1>
            {p.description && <p className="text-sm text-slate-500 dark:text-muted">{p.description}</p>}
          </div>
          <Button variant="ghost" onClick={() => setEditing(true)}>Editar</Button>
          <div ref={menuBox} className="relative">
            <Button variant="ghost" aria-label="Más acciones" aria-expanded={menu} onClick={() => setMenu(!menu)}><Icon icon={DotsThree} className="size-4" /></Button>
            {menu && <div className="notif-in absolute right-0 top-full z-30 mt-1 w-48 rounded-lg border border-slate-200 bg-white p-1 shadow-xl dark:border-border dark:bg-surface">
              <button type="button" className={item} onClick={() => { setProject(p.id); setMenu(false); }}>Seleccionar proyecto</button>
              <button type="button" className={`${item} text-red-600 dark:text-red-400`} onClick={() => { setMenu(false); askConfirm("¿Archivar el proyecto?", "Archivar").then((ok) => ok && archive.mutate()); }}>Archivar</button>
            </div>}
          </div>
        </header>
        {!hasFolder && <Card>
          <h2 className="mb-2 font-semibold">{(repos.data?.length ?? 0) > 1 ? "Repositorios" : "Repositorio"}</h2>
          {(repos.data ?? []).map((r) => <RepoRow key={r.id} repo={r} />)}
          {repos.isSuccess && repos.data.length === 0 && <>
            <p className="mb-2 text-sm text-slate-500 dark:text-muted">Sin repositorio vinculado.</p>
            <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); if (remote.trim()) add.mutate(); }}>
              <Input value={remote} onChange={(e) => setRemote(e.target.value)} placeholder="git@github.com:usuario/repo.git" aria-label="Remoto de Git" />
              <Button disabled={!remote.trim() || add.isPending}>Vincular</Button>
            </form>
            <ErrorText error={add.error} />
          </>}
        </Card>}
        {repos.isSuccess && !repos.data.length && <Environments project={id} named={false} />}
        {(repos.data ?? []).map((r) => <Environments project={id} key={r.id} repo={r} named={repos.data!.length > 1} />)}
        <div className="grid gap-3 sm:grid-cols-2">
          <TasksSummary project={p.id} />
          <MemoriesSummary project={p.id} />
        </div>
        {editing && <ProjectForm project={p} onClose={() => setEditing(false)} />}
      </>}
    </div>
  );
}

function RepoRow({ repo }: { repo: Repository }) {
  const name = repoName(repo.remote_url);
  return (
    <div className="flex items-center gap-3 border-t border-slate-200 py-2 first-of-type:border-t-0 dark:border-border">
      <Icon icon={GithubLogo} className="size-5 shrink-0" />
      <div className="min-w-0 flex-1">
        <p className="truncate font-mono text-sm" title={repo.remote_url}>{name}</p>
        <p className="text-xs text-slate-500 dark:text-muted">Rama principal: {repo.default_branch}</p>
      </div>
      {repo.remote_url.includes("github.com") && <a href={`https://github.com/${name}`} target="_blank" rel="noreferrer" className={pill}>Abrir en GitHub <Icon icon={ArrowSquareOut} className="size-3.5" /></a>}
    </div>
  );
}

// Environments lists where a repository is kept; each machine has its own path.
function Environments({ project, repo, named }: { project: string; repo?: Repository; named: boolean }) {
  const qc = useQueryClient();
  const mobile = useMobile();
  const canOpenLocal = canOpenLocalFolder(mobile);
  const envs = useAllEnvironments();
  const locations = useRepositoryLocations();
  const folders = useProjectLocations();
  const paths = useRepositoryPaths();
  const [choosing, setChoosing] = useState<{ env?: string }>();
  const [dir, setDir] = useState("");
  const pathOf = (env: { id: string; node: string }) => !repo ? folders.data?.find((l) => l.project_id === project && l.node_id === env.node)?.path || "" : (env.id === "local" ? paths.data?.[repo.id] : undefined)
    || locations.data?.find((l) => l.repository_id === repo.id && l.node_id === env.node && !l.archived_at)?.path || "";
  const linked = envs.filter((e) => pathOf(e));
  const free = envs.filter((e) => !pathOf(e));
  const chosen = envs.find((e) => e.id === choosing?.env);
  const close = () => { setChoosing(undefined); setDir(""); };
  const save = useSetNodePath(project, repo?.id, {
    onSuccess: () => { qc.invalidateQueries({ queryKey: qk.repositoryPaths() }); qc.invalidateQueries({ queryKey: qk.repositoryLocations() }); qc.invalidateQueries({ queryKey: qk.projectLocations() }); close(); }
  });
  const openFolder = useOpenFolder();
  return (
    <Card>
      <div className="mb-2 flex items-center gap-2">
        <h2 className="min-w-0 flex-1 truncate font-semibold">Entornos · {linked.length}{named && repo && <span className="font-normal text-slate-500 dark:text-muted"> · {repoName(repo.remote_url)}</span>}</h2>
        {free.length > 0 && <Button variant="ghost" onClick={() => setChoosing({})}><Icon icon={Plus} className="size-4" />Añadir entorno</Button>}
      </div>
      <ErrorText error={folders.error ?? locations.error ?? paths.error ?? openFolder.error} />
      {linked.map((e) => (
        <div key={e.id} className="flex items-center gap-3 border-t border-slate-200 py-2 first-of-type:border-t-0 dark:border-border">
          <span aria-hidden="true" className={`size-2 shrink-0 rounded-full ${e.online ? "bg-emerald-500" : "bg-slate-300 dark:bg-slate-600"}`} />
          <div className="min-w-0 flex-1">
            <p className="text-sm">{e.name}<span className="text-xs text-slate-500 dark:text-muted">{e.id === "local" ? " · este entorno" : e.online ? " · conectado" : " · desconectado"}</span></p>
            <p className="truncate font-mono text-xs text-slate-500 dark:text-muted" title={pathOf(e)}>{pathOf(e)}</p>
          </div>
          {canOpenLocal && e.id === "local" && <Button variant="ghost" disabled={openFolder.isPending} onClick={() => openFolder.mutate({ node: e.id, path: pathOf(e) })}><Icon icon={FolderOpen} className="size-4" />Abrir carpeta</Button>}
          {e.online && <Button variant="ghost" onClick={() => setChoosing({ env: e.id })}>Cambiar ruta</Button>}
        </div>
      ))}
      {locations.isSuccess && linked.length === 0 && <p className="text-sm text-slate-500 dark:text-muted">Añade la carpeta del proyecto en un entorno.</p>}
      {choosing && (
        <Modal title={chosen ? `Carpeta en ${chosen.name}` : "Añadir entorno"} onClose={close} wide>
          {chosen ? <FolderPicker env={chosen} dir={dir} onDir={setDir} onBack={() => { setChoosing({}); setDir(""); }} onPick={(path) => { if (!save.isPending) save.mutate({ node: chosen.id, path }); }} />
            : <div className="space-y-1">{free.map((e) => (
              <button key={e.id} type="button" disabled={!e.online} onClick={() => setChoosing({ env: e.id })} className="flex min-h-11 w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-slate-100 disabled:opacity-40 dark:hover:bg-raised">
                <span className="flex-1">{e.name}</span>{!e.online && <span className="text-xs">desconectado</span>}
              </button>
            ))}</div>}
          <ErrorText error={save.error} />
        </Modal>
      )}
    </Card>
  );
}

const summary = "block rounded-lg border border-slate-200 bg-white p-4 hover:border-slate-400 dark:border-border dark:bg-surface dark:hover:border-muted";

function TasksSummary({ project }: { project: string }) {
  const board = useKanban(project);
  return (
    <Link to="/tasks" onClick={() => setProject(project)} className={summary}>
      <h2 className="mb-2 font-semibold">Tareas ›</h2>
      <div className="flex justify-between gap-2">
        {TASK_GROUPS.map((g) => (
          <div key={g.label}>
            <p className="text-xl font-semibold">{board.data ? board.data.cards.filter((c) => g.columns.includes(c.column)).length : "–"}</p>
            <p className="text-xs text-slate-500 dark:text-muted">{g.label}</p>
          </div>
        ))}
      </div>
      <ErrorText error={board.error} />
    </Link>
  );
}

function MemoriesSummary({ project }: { project: string }) {
  const memories = useProjectMemories(project);
  const latest = [...(memories.data ?? [])].sort((a, b) => b.updated_at.localeCompare(a.updated_at))[0];
  return (
    <Link to="/memories" onClick={() => setProject(project)} className={summary}>
      <h2 className="mb-2 font-semibold">Memorias ›</h2>
      <p className="text-xl font-semibold">{memories.data?.length ?? "–"}</p>
      <p className="truncate text-xs text-slate-500 dark:text-muted">{latest ? `Última: ${latest.title || latest.content}` : memories.isSuccess ? "Sin memorias" : ""}</p>
      <ErrorText error={memories.error} />
    </Link>
  );
}
