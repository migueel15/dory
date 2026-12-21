import { get, post, put, req, resource } from "./http";
import type { Project, ProjectLocation, Repository, RepositoryLocation } from "./types.gen";

export type GithubRepo = { name_with_owner: string; url: string; is_private: boolean; default_branch: string };
export type RegisterProjectInput = { restore_project_id?: string; remote_url?: string; path?: string; name?: string };
export type RegisterProjectResult = {
  project: { id: string; slug: string; name: string };
  created: boolean;
  cloned: boolean;
  path: string;
};

export const projectsApi = {
  projects: resource<Project, Partial<Project>>("/projects"),
  repositories: resource<Repository, Partial<Repository>>("/repositories"),
  projectLocations: () => get<ProjectLocation[]>("/project-locations"),
  setProjectPath: (node: string, id: string, path: string) => put<void>(`/nodes/${node}/projects/${id}/path`, { path }),
  repositoryLocations: () => get<RepositoryLocation[]>("/repository-locations"),
  projectFromRepository: (body: { name: string; slug: string; description: string; remote_url: string; default_branch: string }) => post<Repository>("/projects/from-repository", body),
  repositoryPaths: () => get<Record<string, string>>("/repository-paths"),
  setRepositoryPath: (id: string, path: string) => put<void>(`/repositories/${id}/path`, { path }),
  githubRepos: (node: string) => get<{ repos: GithubRepo[] }>(`/nodes/${node}/github/repos`),
  registerProject: (node: string, body: RegisterProjectInput, signal?: AbortSignal) =>
    req<RegisterProjectResult>("POST", `/nodes/${node}/projects/register`, body, signal),
};
