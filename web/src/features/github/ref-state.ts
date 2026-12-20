import { useCallback } from "react";
import { useGithubOverview, useGithubRefState } from "../../api/queries/github";
import { githubRefKey, isRefState, pullState, type GithubRefState } from "../../lib/github-refs";

export type GithubRefInfo = { pull: boolean; title: string; state?: GithubRefState };

// useGithubRef tells what a reference is and its state now. The open ones are
// in the overview, which keeps itself up to date; GitHub is asked for the rest.
// It is undefined until it is known, or without a repository.
export function useGithubRef(repo = "", number = 0): GithubRefInfo | undefined {
  const key = githubRefKey(repo, number);
  const find = useCallback((o: { pulls: { repo: string; number: number; title: string; draft: boolean; mergeable: string }[]; issues: { repo: string; number: number; title: string }[] }): GithubRefInfo | null => {
    const same = (i: { repo: string; number: number }) => i.number === number && githubRefKey(i.repo, i.number) === key;
    const pull = o.pulls?.find(same);
    if (pull) return { pull: true, title: pull.title, state: pullState(pull) };
    const issue = o.issues?.find(same);
    return issue ? { pull: false, title: issue.title, state: "open" } : null;
  }, [key, number]);
  const enabled = !!repo && number > 0;
  const open = useGithubOverview<GithubRefInfo | null>({ enabled, staleTime: 60_000, retry: false, select: find });
  const other = useGithubRefState(repo, number, { enabled: enabled && open.data === null, staleTime: 10 * 60_000, retry: false }).data;
  if (open.data) return open.data;
  return other && { pull: other.kind === "pulls", title: other.title, state: isRefState(other.state) ? other.state : undefined };
}
