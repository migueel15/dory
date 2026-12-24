// Hooks of projects, repositories, folders of a node and memories.
import { useQuery,useQueryClient } from "@tanstack/react-query";
import { api,type Project } from "../client";
import { useCall,type MOpts,type Of,type Opts } from "./hooks";
import { qk } from "./keys";

export const useProject = (id: string, o?: Opts<Of<typeof api.projects.get>>) =>
  useQuery({ queryKey: qk.project(id), queryFn: () => api.projects.get(id), ...o });
export const useProjectRepositories = (id: string, o?: Opts<Of<typeof api.repositories.list>>) =>
  useQuery({ queryKey: qk.repositoriesOf(id), queryFn: () => api.repositories.list({ project_id: id }), ...o });
export const useRepositoryPaths = (o?: Opts<Of<typeof api.repositoryPaths>>) =>
  useQuery({ queryKey: qk.repositoryPaths(), queryFn: api.repositoryPaths, ...o });
export const useFolders = (node: string | undefined, dir: string, hidden: boolean, o?: Opts<Of<typeof api.folders>>) =>
  useQuery({ queryKey: qk.folders(node, dir, hidden), queryFn: () => api.folders(node!, dir, hidden), ...o });
export const useOpenFolder = (o?: MOpts<void, { node: string; path: string }>) =>
  useCall(({ node, path }: { node: string; path: string }) => api.openFolder(node, path), o);
export const useCheckout = (node: string | undefined, path: string | undefined, o?: Opts<Of<typeof api.checkout>>) =>
  useQuery({ queryKey: qk.checkout(node, path), queryFn: () => api.checkout(node!, path!), ...o });

export const useGithubRepos = (node: string | undefined, o?: Opts<Of<typeof api.githubRepos>>) =>
  useQuery({ queryKey: qk.githubRepos(node), queryFn: () => api.githubRepos(node!), enabled: !!node, ...o });

export const useRegisterProject = (
  node: string | undefined,
  o?: MOpts<Of<typeof api.registerProject>, { body: Parameters<typeof api.registerProject>[1]; signal?: AbortSignal }>,
) => useCall(({ body, signal }: { body: Parameters<typeof api.registerProject>[1]; signal?: AbortSignal }) => api.registerProject(node!, body, signal), o);

export const useCreateRepository = (project: string, remote: string, o?: MOpts<Of<typeof api.repositories.create>, void>) =>
  useCall(() => api.repositories.create({ project_id: project, remote_url: remote }), o);
export const useArchiveProject = (id: string, o?: MOpts<Of<typeof api.projects.archive>, void>) => useCall(() => api.projects.archive(id), o);
// useUpdateProject saves only the given fields, so each one is edited on its own.
export const useUpdateProject = (id: string) => {
  const qc = useQueryClient();
  return useCall((fields: Partial<Project>) => api.projects.update(id, fields), {
    onSuccess: (p) => {
      qc.setQueryData(qk.project(id), p);
      qc.invalidateQueries({ queryKey: qk.projects() });
      qc.invalidateQueries({ queryKey: qk.board() });
    },
  });
};
export const useProjectMemories = (id: string) =>
  useQuery({ queryKey: [...qk.memories(), "project", id], queryFn: () => api.memories.list({ scope: "project", scope_id: id }) });
export const useSetNodePath = (project: string, repository: string | undefined, o?: MOpts<void, { node: string; path: string }>) =>
  useCall(({ node, path }: { node: string; path: string }) => repository ? api.setNodeRepositoryPath(node, repository, path) : api.setProjectPath(node, project, path), o);
export const useSetRepositoryPath = (id: string, path: string, o?: MOpts<void, void>) => useCall(() => api.setRepositoryPath(id, path), o);

type ProjectFields = { name: string; slug: string; description: string; };
// useAddProject creates a project, from a repository of a node when it has a
// remote (one project per repository, whatever node adds it); it gives the id.
export const useAddProject = (fields: () => ProjectFields & { remote: string; branch: string; node: string; path: string }, o?: MOpts<string, void>) =>
  useCall(async () => {
    const { remote, branch, node, path, ...project } = fields();
    if (!remote) return (await api.projects.create(project)).id;
    const r = await api.projectFromRepository({ ...project, remote_url: remote, default_branch: branch || "main" });
    await api.setNodeRepositoryPath(node, r.id, path);
    return r.project_id;
  }, o);

export const useSaveMemory = (id: string | undefined, body: () => Parameters<typeof api.memories.create>[0], o?: MOpts<Of<typeof api.memories.create>, void>) =>
  useCall(() => (id ? api.memories.update(id, body()) : api.memories.create(body())), o);
export const useArchiveMemory = (id: string | undefined, o?: MOpts<Of<typeof api.memories.archive>, void>) => useCall(() => api.memories.archive(id!), o);
