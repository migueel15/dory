import { Code, FolderOpen } from "@phosphor-icons/react";
import { Link } from "@tanstack/react-router";
import { useProjects } from "../api/queries/hooks";
import { FilesPanel } from "../features/files/files-panel";
import { useEditorFollowProject, useEditorProject } from "../lib/files/editor-settings";
import { projectScope } from "../lib/files/scope";
import { setProject, useProject } from "../project";

export function Editor() {
  const globalProject = useProject();
  const [follow] = useEditorFollowProject();
  const [ownProject, setOwnProject] = useEditorProject();
  const effectiveId = follow ? globalProject : ownProject;
  const projects = useProjects();
  const project = projects.data?.find((p) => p.id === effectiveId);
  const pick = (id: string) => follow ? setProject(id) : setOwnProject(id);
  const back = () => follow ? setProject("") : setOwnProject("");

  if (effectiveId) {
    return (
      <div className="flex h-[calc(100dvh_-_3rem_-_1px_-_var(--tabbar))] min-h-0 flex-col sm:h-[calc(100dvh-1rem-2px)]">
        <FilesPanel scope={projectScope(effectiveId)} active title={project?.name ?? "Proyecto"} onBack={back} />
      </div>
    );
  }

  return (
    <div className="flex min-h-full flex-col items-center justify-center gap-4 py-8">
      <div className="grid size-12 place-items-center rounded-xl bg-slate-100 text-slate-600 dark:bg-raised dark:text-text-secondary">
        <Code weight="duotone" className="size-6" aria-hidden="true" />
      </div>
      <div className="text-center">
        <h1 className="text-base font-semibold text-slate-900 dark:text-white">Elige un proyecto para abrir su editor</h1>
        {projects.isPending && <p className="mt-1 text-sm text-slate-500 dark:text-muted">Cargando proyectos…</p>}
        {projects.isError && <p role="alert" className="mt-1 text-sm text-red-700 dark:text-red-300">No se pudieron cargar los proyectos.</p>}
        {!projects.isPending && !projects.isError && projects.data?.length === 0 && (
          <p className="mt-1 text-sm text-slate-500 dark:text-muted">
            Crea un proyecto con carpeta local desde <Link to="/projects" className="font-medium text-blue-700 hover:underline dark:text-accent-text">Proyectos</Link>.
          </p>
        )}
      </div>
      {!!projects.data?.length ? (
        <div className="grid w-full max-w-xl gap-2 sm:grid-cols-2">
          {projects.data.map((p) => (
            <button key={p.id} type="button" onClick={() => pick(p.id)}
              className="flex min-h-11 items-center gap-3 rounded-lg border border-slate-200 bg-white px-3 py-2 text-left text-sm font-medium text-slate-800 hover:border-slate-300 hover:bg-slate-50 dark:border-border dark:bg-surface dark:text-text dark:hover:bg-raised">
              <FolderOpen weight="duotone" className="size-5 shrink-0 text-slate-500 dark:text-muted" aria-hidden="true" />
              <span className="min-w-0 truncate">{p.name}</span>
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
