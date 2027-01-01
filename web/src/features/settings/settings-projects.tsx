import { useEffect, useState } from "react";
import { Link } from "@tanstack/react-router";
import { CaretRight, Desktop, Plus } from "@phosphor-icons/react";
import { repoName } from "../../api/client";
import { useMesh, useNode, useProjectLocations, useProjects, useRepositories, useRepositoryLocations } from "../../api/queries/hooks";
import { Icon } from "../../components/icon";
import { ProjectIcon } from "../../components/project-icon";
import { Button, ErrorText, Input, Notice, SettingGroup, SettingRow } from "../../components/ui";
import { NewProject } from "../../pages/projects";
import { NodeDiff, useNodeSettings, type SectionProps } from "./settings-node";

const DEFAULT_ROOT = "~/repos";

// useEnvironments maps each repository or project to the node names that store it.
function useEnvironments() {
  const node = useNode();
  const mesh = useMesh();
  const locations = useRepositoryLocations();
  const folders = useProjectLocations();
  const name = (id: string) =>
    id === node.data?.node.id
      ? node.data.node.name
      : mesh.data?.peers.find((p) => p.id === id)?.name ?? id.slice(0, 8);
  return (repoId: string, projectId?: string) =>
    (projectId
      ? (folders.data ?? []).filter((l) => l.project_id === projectId)
      : (locations.data ?? []).filter((l) => l.repository_id === repoId)
    ).map((l) => name(l.node_id));
}

// ProjectsSettings combines the per-node projects folder setting (used when
// cloning without an explicit path) with the projects list.
export function ProjectsSettings({ node }: SectionProps) {
  const settings = useNodeSettings(node);
  const current = settings.get("projects")?.root ?? "";
  const [text, setText] = useState(current);
  const [adding, setAdding] = useState(false);

  const projects = useProjects();
  const repos = useRepositories();
  const folders = useProjectLocations();
  const envs = useEnvironments();

  useEffect(() => setText(current), [current]);

  const save = () => {
    const next = text.trim() || DEFAULT_ROOT;
    setText(next);
    if (next !== current) settings.setPath(["projects", "root"], next);
  };

  const list = projects.data ?? [];

  return (
    <div className="space-y-6">
      <div className="space-y-2">
        <SettingGroup>
          <SettingRow
            title="Carpeta de proyectos"
            htmlFor="projects-root"
            help={<>Carpeta base donde se clonan los repositorios. Si se deja vacía, se usa <code className="font-mono">{DEFAULT_ROOT}</code>.</>}
          >
            <NodeDiff
              settings={settings}
              field={["projects", "root"]}
              format={(v) => (v as string | undefined) || DEFAULT_ROOT}
            />
            <Input
              id="projects-root"
              type="text"
              className="w-full font-mono sm:h-8 sm:w-64"
              value={text}
              placeholder={DEFAULT_ROOT}
              aria-label="Carpeta de proyectos"
              disabled={!settings.loaded || settings.pending}
              onChange={(e) => setText(e.target.value)}
              onBlur={save}
            />
          </SettingRow>
        </SettingGroup>
        <ErrorText error={settings.error} />
      </div>

      <div className="space-y-2">
        <SettingGroup
          title="Proyectos"
          action={
            <Button type="button" className="sm:h-8" onClick={() => setAdding(true)}>
              <Icon icon={Plus} className="size-3.5" aria-hidden="true" />
              Nuevo proyecto
            </Button>
          }
        >
          {projects.isLoading ? (
            <div className="p-3"><Notice loading /></div>
          ) : list.length === 0 ? (
            <div className="p-3"><Notice>No hay proyectos.</Notice></div>
          ) : (
            list.map((p) => {
              const pRepos = (repos.data ?? []).filter((r) => r.project_id === p.id);
              const location =
                pRepos.map((r) => repoName(r.remote_url)).join(", ") ||
                folders.data?.find((f) => f.project_id === p.id)?.path ||
                "Sin carpeta";
              const nodeNames = [
                ...new Set(pRepos.flatMap((r) => envs(r.id)).concat(envs("", p.id))),
              ];
              return (
                <Link
                  key={p.id}
                  to="/projects/$id"
                  params={{ id: p.id }}
                  className="flex min-h-11 items-center gap-3 px-4 py-3 hover:bg-slate-50 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent-mark dark:hover:bg-raised sm:min-h-0"
                >
                  <ProjectIcon project={p} />
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-sm font-medium text-slate-900 dark:text-text">{p.name}</div>
                    <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-500 dark:text-muted">
                      <span className="truncate font-mono">{location}</span>
                      {nodeNames.length > 0 && (
                        <span className="inline-flex shrink-0 items-center gap-1">
                          <Icon icon={Desktop} className="size-3.5" aria-hidden="true" />
                          {nodeNames.join(", ")}
                        </span>
                      )}
                    </div>
                  </div>
                  <Icon icon={CaretRight} className="size-4 shrink-0 text-slate-400 dark:text-muted" aria-hidden="true" />
                </Link>
              );
            })
          )}
        </SettingGroup>
        <ErrorText error={projects.error} />
      </div>

      {adding && <NewProject onClose={() => setAdding(false)} />}
    </div>
  );
}
