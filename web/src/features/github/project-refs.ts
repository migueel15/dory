import { useEffect, useMemo, useState } from "react";
import { repoName } from "../../api/client";
import { useGithubOverview, useSearchClosedGithub } from "../../api/queries/github";
import { useRepositories } from "../../api/queries/hooks";
import { closedQuery, githubRefKey, isRefState, pullState, searchGithubRefs, type GithubRefItem } from "../../lib/github-refs";

// ProjectRefs are the GitHub references at hand in a conversation: the
// repository of `#N`, when the project has a single one, and the open issues
// and pull requests.
export type ProjectRefs = {
  project: string;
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
      ...(pulls ?? []).map((p) => ({ ...p, pull: true, state: pullState(p) })),
      ...(issues ?? []).map((i) => ({ ...i, pull: false, state: "open" as const })),
    ].sort((a, b) => b.updated_at.localeCompare(a.updated_at))
      .map(({ repo, number, title, pull, url, state }): GithubRefItem => ({ repo, number, title, pull, url, state }));
    const own = new Set(repos.map((r) => r.toLowerCase()));
    return {
      project,
      repo: repos.length === 1 ? repos[0] : undefined,
      items: all.filter((i) => own.has(i.repo.toLowerCase())),
      open: new Map(all.map((i) => [githubRefKey(i.repo, i.number), i])),
      several: repos.length > 1,
      loading: overview.isPending,
    };
  }, [project, repositories.data, pulls, issues, overview.isPending]);
}

// useRefSearch looks for the text after "#": the open ones at once, and the
// closed ones in GitHub after a pause. Without text it lists the open ones.
export function useRefSearch(refs: ProjectRefs | undefined, query: string | undefined) {
  const wanted = refs && query !== undefined ? closedQuery(query) : "";
  const [asked, setAsked] = useState("");
  useEffect(() => {
    const timer = window.setTimeout(() => setAsked(wanted), wanted ? 350 : 0);
    return () => window.clearTimeout(timer);
  }, [wanted]);
  const closed = useSearchClosedGithub(asked, refs?.project ?? "", { enabled: !!asked && !!wanted, staleTime: 5 * 60_000, retry: false });
  const items = useMemo(() => {
    if (!refs || query === undefined) return [];
    const old = !wanted ? [] : (closed.data?.items ?? []).filter((i) => !refs.open.has(githubRefKey(i.repo, i.number))).map((i): GithubRefItem => ({
      repo: i.repo, number: i.number, title: i.title, pull: i.kind === "pulls",
      url: `https://github.com/${i.repo}/${i.kind === "pulls" ? "pull" : "issues"}/${i.number}`,
      state: isRefState(i.state) ? i.state : undefined,
    }));
    return searchGithubRefs([...refs.items, ...old], query);
  }, [refs, query, wanted, closed.data]);
  return { items, searching: !!wanted && (asked !== wanted || closed.isFetching), failed: !!wanted && closed.isError };
}
