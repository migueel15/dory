// Text references to GitHub: `#613` in the repository of the thread and
// `owner/repo#613` in any. They become links with this href, which RefLink reads.
const HREF = "#github-ref/";
const TEXT = /(^|[^\w/.#&:-])(?:([\w-]+\/[\w.-]+))?#(\d{1,6})(?![\w-]|[.,]\d)/g;

// linkifyGithubRefs works on prose, without code or links. repo is the one that
// `#N` belongs to; known tells the open ones. A single digit is usually a
// position in a list ("opción #1"), so it only links when it is known.
export function linkifyGithubRefs(prose: string, repo?: string, known: (repo: string, number: number) => boolean = () => false): string {
  if (!prose.includes("#")) return prose;
  return prose.replace(TEXT, (all, before: string, named: string | undefined, number: string) => {
    const target = named ?? repo;
    if (!target || (!named && number.length === 1 && !known(target, Number(number)))) return all;
    return `${before}[${named ?? ""}#${number}](${HREF}${target}/${number})`;
  });
}

export function parseGithubRef(href = ""): { owner: string; repo: string; number: string } | undefined {
  if (!href.startsWith(HREF)) return undefined;
  const [owner, repo, number] = href.slice(HREF.length).split("/");
  return owner && repo && number ? { owner, repo, number } : undefined;
}

export type GithubRefState = "open" | "pending" | "draft" | "conflict" | "merged" | "closed" | "not_planned";
export type GithubRefItem = { repo: string; number: number; title: string; pull: boolean; url: string; state?: GithubRefState };

// pullState is the state of an open pull request: a conflict shows first, as it
// blocks even a draft. An open PR is only ready ("open") when required reviews
// and CI have passed.
export const pullState = (p: {
  draft: boolean;
  mergeable: string;
  review_decision?: string;
  ci?: string;
  ci_failed?: number;
  ci_pending?: number;
}): GithubRefState => {
  if (p.mergeable === "CONFLICTING") return "conflict";
  if (p.draft) return "draft";
  if (p.review_decision === "REVIEW_REQUIRED" || p.review_decision === "CHANGES_REQUESTED") return "pending";
  const ciPending = (p.ci_pending ?? 0) > 0 || p.ci === "PENDING" || p.ci === "EXPECTED";
  const ciFailed = (p.ci_failed ?? 0) > 0 || p.ci === "FAILURE" || p.ci === "ERROR" || p.ci === "CANCELLED";
  if (ciPending || ciFailed) return "pending";
  return "open";
};

const STATE_LABEL: Record<GithubRefState, string> = {
  open: "Lista", pending: "Pendiente", draft: "Borrador", conflict: "Con conflictos", merged: "Fusionada", closed: "Cerrada", not_planned: "No planificada",
};
export const isRefState = (s = ""): s is GithubRefState => Object.hasOwn(STATE_LABEL, s);
export const refStateLabel = (s?: GithubRefState) => (s ? STATE_LABEL[s] : "");

// refTone is the color of a state, the same as in the list of threads. A closed
// issue is done, and a closed pull request was discarded.
export type RefTone = "open" | "warning" | "muted" | "alert" | "done" | "github";
export function refTone(pull: boolean, state?: GithubRefState): RefTone {
  if (!state) return "github";
  if (state === "open") return "open";
  if (state === "pending") return "warning";
  if (state === "draft" || state === "not_planned") return "muted";
  if (state === "merged" || (state === "closed" && !pull)) return "done";
  return "alert";
}

export const githubRefKey = (repo: string, number: number | string) => `${repo.toLowerCase()}#${number}`;

const fold = (t: string) => t.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();

// searchGithubRefs keeps the ones whose number starts with the query, or whose
// title has all its words.
export function searchGithubRefs(items: GithubRefItem[], query: string): GithubRefItem[] {
  const q = fold(query).trim();
  if (!q) return items;
  if (/^\d+$/.test(q)) return items.filter((i) => String(i.number).startsWith(q));
  const words = q.split(/\s+/);
  return items.filter((i) => { const title = fold(i.title); return words.every((w) => title.includes(w)); });
}

// closedQuery is what to ask GitHub for while the user types after "#": an
// exact number, or up to four words of a title. Empty means nothing to ask yet.
export function closedQuery(query: string): string {
  const q = query.trim();
  if (/^\d+$/.test(q)) return `#${Number(q)}`;
  return q.length >= 3 && q.split(/\s+/).length <= 4 ? q : "";
}
