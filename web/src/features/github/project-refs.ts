import { useMemo } from "react";
import { repoName } from "../../api/client";
import { useGithubOverview } from "../../api/queries/github";
import { useRepositories } from "../../api/queries/hooks";
import { githubRefKey, type GithubRefItem } from "../../lib/github-refs";

// ProjectRefs are the GitHub references at hand in a conversation: the
// repository of `#N`, when the project has a single one, and the open issues
// and pull requests.
export type ProjectRefs = {
  repo?: string;
  // items are the open ones of the project, the latest first; open has all.
  items: GithubRefItem[];
  open: Map<string, GithubRefItem>;
  several: boolean;
  loading: boolean;
};

// useProjectRefs is undefined for a project without a GitHub repository.
export function useProjectRefs(project?: string | null): ProjectRefs | undefined {
  const repositories = useRepositories({ enabled: !!project, staleTime: 60_000 });
  const overview = useGithubOverview({ enabled: !!project, staleTime: 60_000, retry: false });
  // Not the whole overview: it changes on each refresh, and every message reads this.
  const { pulls, issues } = overview.data ?? {};
  return useMemo(() => {
    const repos = (repositories.data ?? []).filter((r) => r.project_id === project && !r.archived_at)
      .map((r) => repoName(r.remote_url)).filter((name) => /^[\w.-]+\/[\w.-]+$/.test(name));
    if (!project || !repos.length) return undefined;
    const all = [
      ...(pulls ?? []).map((p) => ({ ...p, pull: true })),
      ...(issues ?? []).map((i) => ({ ...i, pull: false })),
    ].sort((a, b) => b.updated_at.localeCompare(a.updated_at))
      .map(({ repo, number, title, pull, url }): GithubRefItem => ({ repo, number, title, pull, url }));
    const own = new Set(repos.map((r) => r.toLowerCase()));
    return {
      repo: repos.length === 1 ? repos[0] : undefined,
      items: all.filter((i) => own.has(i.repo.toLowerCase())),
      open: new Map(all.map((i) => [githubRefKey(i.repo, i.number), i])),
      several: repos.length > 1,
      loading: overview.isPending,
    };
  }, [project, repositories.data, pulls, issues, overview.isPending]);
}
