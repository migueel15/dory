import { ArrowSquareOut,DotsThree,FolderOpen,GithubLogo,PencilSimple,Plus } from "@phosphor-icons/react";
import { Icon } from "../components/icon";
import { useQueryClient } from "@tanstack/react-query";
import { Link,useParams } from "@tanstack/react-router";
import { useState } from "react";
import { repoName,type Project,type Repository } from "../api/client";
import { useBoard,useKanban,useRepositoryLocations,useProjectLocations } from "../api/queries/hooks";
import { qk } from "../api/queries/keys";
import { useArchiveProject,useCreateRepository,useOpenFolder,useProject,useProjectMemories,useProjectRepositories,useRepositoryPaths,useSetNodePath,useUpdateProject } from "../api/queries/projects";
import { askConfirm } from "../components/confirm";
import { InlineText } from "../components/inline-text";
import { ProjectIconPicker } from "../components/project-icon-picker";
import { Arrow,Button,Card,ErrorText,Input,Modal,Select,pill } from "../components/ui";
import { DictationField } from "../features/composer/dictation-field";
import { useDictationInProgress } from "../features/composer/local-dictation";
import { useOutside } from "../features/composer/model-picker";
import { canOpenLocalFolder } from "../lib/folder-path";
import { useMobile } from "../lib/use-mobile";
import { setProject } from "../project";
import { FolderPicker,useAllEnvironments } from "./projects";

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
  const update = useUpdateProject(id);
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
        <header className="flex items-start gap-3">
          <ProjectIconPicker project={p} />
          <div className="min-w-0 flex-1">
            <h1><InlineText label="Cambiar nombre" value={p.name} onSave={(name) => update.mutateAsync({ name })} className="text-xl font-semibold" /></h1>
            <InlineText label="Cambiar slug" value={p.slug} onSave={(slug) => update.mutateAsync({ slug })} className="font-mono text-xs text-slate-500 dark:text-muted" />
          </div>
          <div ref={menuBox} className="relative">
            <Button variant="ghost" aria-label="Más acciones" aria-expanded={menu} onClick={() => setMenu(!menu)}><Icon icon={DotsThree} className="size-4" /></Button>
            {menu && <div className="notif-in absolute right-0 top-full z-30 mt-1 w-48 rounded-lg border border-slate-200 bg-white p-1 shadow-xl dark:border-border dark:bg-surface">
              <button type="button" className={item} onClick={() => { setProject(p.id); setMenu(false); }}>Seleccionar proyecto</button>
              <button type="button" className={`${item} text-red-600 dark:text-red-400`} onClick={() => { setMenu(false); askConfirm("¿Archivar el proyecto?", "Archivar").then((ok) => ok && archive.mutate()); }}>Archivar</button>
            </div>}
          </div>
        </header>
        <Description key={p.id} project={p} />
        <KanbanCard project={p} />
        {(repos.data ?? []).map((r) => <Environments key={r.id} project={id} repo={r} hideRepo={hasFolder} />)}
        {repos.isSuccess && !repos.data.length && <>
          {!hasFolder && <Card>
            <h2 className="mb-2 font-semibold">Repositorio</h2>
            <p className="mb-2 text-sm text-slate-500 dark:text-muted">Sin repositorio vinculado.</p>
            <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); if (remote.trim()) add.mutate(); }}>
              <Input value={remote} onChange={(e) => setRemote(e.target.value)} placeholder="git@github.com:usuario/repo.git" aria-label="Remoto de Git" />
              <Button disabled={!remote.trim() || add.isPending}>Vincular</Button>
            </form>
            <ErrorText error={add.error} />
          </Card>}
          <Environments project={id} />
        </>}
        <MemoriesSummary project={p.id} />
      </>}
    </div>
  );
}

// Description edits the project's description in place.
function Description({ project }: { project: Project }) {
  const [draft, setDraft] = useState<string>();
  const dictating = useDictationInProgress();
  const save = useUpdateProject(project.id);
  const close = () => { setDraft(undefined); save.reset(); };
  if (draft === undefined) return (
    <button type="button" title="Editar descripción" onClick={() => setDraft(project.description)}
      className="group -mx-2 flex w-[calc(100%+1rem)] items-start gap-2 rounded-md px-2 py-1.5 text-left text-sm text-slate-600 hover:bg-slate-100 max-sm:min-h-11 dark:text-text-secondary dark:hover:bg-raised">
      <span className="min-w-0 whitespace-pre-wrap break-words">{project.description || <span className="text-slate-500 dark:text-muted">Añadir descripción…</span>}</span>
      <Icon icon={PencilSimple} className="mt-0.5 size-4 shrink-0 text-slate-500 dark:text-muted" />
    </button>
  );
  return (
    <form className="space-y-2" onSubmit={(e) => { e.preventDefault(); if (!dictating) save.mutate({ description: draft.trim() }, { onSuccess: close }); }}>
      <DictationField autoFocus aria-label="Descripción" rows={3} value={draft} onValue={setDraft} onKeyDown={(e) => { if (e.key === "Escape") close(); }} />
      <ErrorText error={save.error} />
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" onClick={close}>Cancelar</Button>
        <Button disabled={dictating || save.isPending}>Guardar</Button>
      </div>
    </form>
  );
}

function RepoRow({ repo }: { repo: Repository }) {
  const name = repoName(repo.remote_url);
  return (
    <div className="flex items-center gap-3">
      <Icon icon={GithubLogo} className="size-5 shrink-0" />
      <div className="min-w-0 flex-1">
        <h2 className="truncate font-mono text-sm font-semibold" title={repo.remote_url}>{name}</h2>
        <p className="text-xs text-slate-500 dark:text-muted">Rama principal: {repo.default_branch}</p>
      </div>
      {repo.remote_url.includes("github.com") && <a href={`https://github.com/${name}`} target="_blank" rel="noreferrer" className={pill}>Abrir en GitHub <Icon icon={ArrowSquareOut} className="size-3.5" /></a>}
    </div>
  );
}

// Environments shows a repository, if any, and where it is kept; each machine
// has its own path.
function Environments({ project, repo, hideRepo }: { project: string; repo?: Repository; hideRepo?: boolean }) {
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
      {repo && !hideRepo && <div className="mb-3 border-b border-slate-200 pb-3 dark:border-border"><RepoRow repo={repo} /></div>}
      <div className="mb-2 flex items-center gap-2">
        <h3 className="min-w-0 flex-1 truncate text-sm font-semibold">Entornos · {linked.length}</h3>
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

const BOARD_SCOPES = [
  { value: "mine", label: "Relacionadas conmigo", help: "Las issues que has creado o tienes asignadas." },
  { value: "mine_or_unassigned", label: "Mías y sin asignar", help: "Las tuyas y las que no tienen a nadie asignado." },
  { value: "all", label: "Todas", help: "Todas las issues abiertas." },
  { value: "none", label: "Ninguna", help: "Ninguna issue sin tarea en Dory." },
];

// KanbanCard sums up the project's kanban and picks which issues it shows.
function KanbanCard({ project }: { project: Project }) {
  const kanban = useKanban(project.id);
  const all = useBoard(project.id);
  const save = useUpdateProject(project.id);
  // The choice shows at once, while it is being saved.
  const scope = (save.isPending && save.variables?.board_scope) || project.board_scope || "mine";
  const hidden = kanban.data && all.data ? Math.max(0, all.data.cards.length - kanban.data.cards.length) : 0;
  return (
    <Card>
      <div className="mb-3 flex items-center gap-2">
        <h2 className="flex-1 font-semibold">Kanban</h2>
        <Link to="/tasks" onClick={() => setProject(project.id)} className={pill}>Abrir Kanban <Arrow /></Link>
      </div>
      <div className="grid grid-cols-4 gap-2">
        {TASK_GROUPS.map((g) => (
          <div key={g.label}>
            <p className="text-xl font-semibold">{kanban.data ? kanban.data.cards.filter((c) => g.columns.includes(c.column)).length : "–"}</p>
            <p className="text-xs text-slate-500 dark:text-muted">{g.label}</p>
          </div>
        ))}
      </div>
      <div className="mt-3 flex flex-col gap-2 border-t border-slate-200 pt-3 text-sm sm:flex-row sm:items-center dark:border-border">
        <div className="min-w-0 flex-1">
          <p className="font-medium">Issues en el Kanban</p>
          <p className="text-xs text-slate-500 dark:text-muted">{BOARD_SCOPES.find((o) => o.value === scope)?.help}{hidden > 0 && ` ${hidden} ${hidden === 1 ? "oculta" : "ocultas"}.`}</p>
        </div>
        <Select ariaLabel="Issues en el Kanban" className="sm:w-60" value={scope} disabled={save.isPending} onChange={(board_scope) => save.mutate({ board_scope })} options={BOARD_SCOPES} />
      </div>
      <p className="mt-2 text-xs text-slate-500 dark:text-muted">Las tareas de Dory y las issues en las que ya trabajas aquí aparecen siempre. La sección de GitHub muestra todas.</p>
      <ErrorText error={save.error ?? kanban.error} />
    </Card>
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
