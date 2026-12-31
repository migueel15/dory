import { CheckCircle,CircleDashed,GitMerge,GitPullRequest,RadioButton,XCircle } from "@phosphor-icons/react";
import { Icon, type IconComponent } from "../../components/icon";
import { useEffect,useRef,useState } from "react";
import type { CardPull } from "../../api/types.gen";
import { useGithubDetail,useGithubOverview } from "../../api/queries/github";
import { useGithubWatch } from "../../api/live";
import { CIIndicator, ciStatus, GitPullRequestClosed, GitPullRequestDraft } from "../github/ci";
import { useBoard } from "../../api/queries/hooks";
import { HoverCard } from "../../components/tooltip";

// A pull request or issue tied to a thread through its task, with its state.
export type GhRef = { kind: "pull" | "issue"; number: number; title: string; state: string; repo?: string; pull?: CardPull };

const LOOK: Record<string, { icon: IconComponent; tone: string; label: string }> = {
  "pull:conflict": { icon: GitPullRequest, tone: "text-danger-text", label: "Conflictos" },
  "pull:changes": { icon: GitPullRequest, tone: "text-warning-text", label: "Cambios solicitados" },
  "pull:pending": { icon: GitPullRequest, tone: "text-warning-text", label: "Pendiente" },
  "pull:open": { icon: GitPullRequest, tone: "text-success-text", label: "Lista" },
  "pull:draft": { icon: GitPullRequestDraft, tone: "text-slate-500 dark:text-muted", label: "Borrador" },
  "pull:merged": { icon: GitMerge, tone: "text-merged-text", label: "Mergeada" },
  "pull:closed": { icon: GitPullRequestClosed, tone: "text-danger-text", label: "Cerrada" },
  "issue:open": { icon: RadioButton, tone: "text-success-text", label: "Abierta" },
  "issue:completed": { icon: CheckCircle, tone: "text-merged-text", label: "Completada" },
  "issue:not_planned": { icon: XCircle, tone: "text-slate-500 dark:text-muted", label: "No planificada" },
  "issue:closed": { icon: CheckCircle, tone: "text-merged-text", label: "Cerrada" },
};
const look = (r: GhRef) => LOOK[`${r.kind}:${r.state}`] ?? { icon: CircleDashed, tone: "text-slate-500 dark:text-muted", label: "Desconocido" };

function pullRef(p: CardPull): GhRef {
  let state = p.state;
  if (state === "open" || state === "draft") {
    if (p.mergeable === "CONFLICTING") state = "conflict";
    else if (state === "open") {
      const ci = ciStatus(p);
      if (p.review_decision === "CHANGES_REQUESTED") state = "changes";
      else if (p.review_decision === "REVIEW_REQUIRED" || ci.running || ci.failed) state = "pending";
    }
  }
  return { kind: "pull", number: p.number, repo: p.repo, title: p.title ?? "", state, pull: p };
}

// A task shares its issue. Each thread only shows PRs from its own cycle.
export function useThreadRefs() {
  useGithubWatch();
  const board = useBoard("", { refetchInterval: 30_000 });
  const threads = useBoard("", { refetchInterval: 30_000 }, true);
  const gh = useGithubOverview({ staleTime: 60_000, retry: false });
  const byThread = new Map<string, GhRef[]>();
  const issues = new Map<string, GhRef>();
  for (const c of board.data?.cards ?? []) {
    const number = c.issue_number ?? (c.source === "github" ? c.number : null);
    if (number) {
      const open = gh.data?.issues.find(i => i.number === number && (!c.repo || i.repo === c.repo));
      issues.set(c.id, {kind:"issue", number, repo:c.repo, title:open?.title ?? c.title, state:c.external_state ?? (open ? "open" : gh.data ? "closed" : "")});
    }
  }
  // The thread projection preserves link order even when several threads share a PR.
  for (const c of threads.data?.cards ?? []) {
    byThread.set(c.id, c.pulls.map(pullRef));
  }
  return (id: string, taskId: string | null) => {
    const issue = taskId && issues.get(taskId);
    const refs = byThread.get(id) ?? [];
    return issue ? [...refs,issue] : refs;
  };
}

export function ThreadRefs({ refs, listVisible }: { refs: GhRef[]; listVisible: boolean }) {
  const pulls = refs.filter(r => r.kind === "pull");
  const latest = pulls.at(-1);
  return <>
    {latest && <RefChip key={`${latest.repo}-${latest.number}`} r={latest} listVisible={listVisible} pulls={pulls} />}
    {refs.filter(r => r.kind === "issue").map(r =>
      <RefChip key={`${r.kind}-${r.repo}-${r.number}`} r={r} listVisible={listVisible} />)}
  </>;
}

// Align the visible numerals with the 14px glyph, including in the hover card.
const refLine = "inline-flex h-3.5 shrink-0 items-center gap-0.5 leading-[0.875rem] tabular-nums";
const numerals = "[text-box:trim-both_cap_alphabetic]";

// RefChip shows the reference and reveals its title on hover.
export function RefChip({ r, listVisible, pulls = [] }: { r: GhRef; listVisible: boolean; pulls?: GhRef[] }) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const chip = useRef<HTMLSpanElement>(null);
  const [inView, setInView] = useState(false);
  const { icon: Glyph, tone, label } = look(r);
  const ci = ciStatus(r.pull);
  const isPull = r.kind === "pull";
  const id = isPull ? r.number : `#${r.number}`;
  const labelKind = isPull ? "PR" : "Issue";
  const kind = isPull ? "pulls" : "issues";
  const repo = r.repo ?? "";
  const needsTitle = !r.title && !!repo;
  useEffect(() => {
    if (!listVisible || !needsTitle || !chip.current) return;
    const observer = new IntersectionObserver(([entry]) => setInView(entry.isIntersecting));
    observer.observe(chip.current);
    return () => observer.disconnect();
  }, [listVisible, needsTitle]);

  const detail = useGithubDetail(repo, kind, r.number, {
    enabled: needsTitle && (Boolean(anchor) || (listVisible && inView)),
    staleTime: 60_000,
    retry: false,
  });
  const title = r.title || (isPull ? detail.data?.pull?.title : detail.data?.issue?.title);
  return (
    <span ref={chip} onPointerEnter={(e) => setAnchor(e.currentTarget)} onPointerLeave={() => setAnchor(null)} aria-label={`${labelKind} ${id} · ${label}${ci.visible ? ` · ${ci.label}` : ""}${pulls.length > 1 ? ` · ${pulls.length} PRs en total` : ""}`}
      className={`${refLine} text-[0.6875rem] ${tone}`}>
      <Icon icon={Glyph} className="size-3.5" /><span className={numerals}>{pulls.length > 1 ? `+${pulls.length - 1}` : id}</span>
      <CIIndicator pull={r.pull} />
      {anchor && (
        <HoverCard key={title ?? ""} anchor={anchor}>
          {/* One line inside the tooltip bubble: state icon, number and title. */}
          <div className="flex max-w-80 items-center justify-center gap-2 leading-[0.875rem]">
            <Icon icon={Glyph} className={`size-3.5 shrink-0 ${tone}`} />
            <span className={`shrink-0 font-semibold tabular-nums ${numerals}`}>{id}</span>
            {ci.visible && <span className="shrink-0">{ci.progress || ci.label}</span>}
            {title && <span className="min-w-0 truncate">{title}</span>}
          </div>
          {pulls.length > 1 && (
            <div className="mt-1.5 flex max-w-80 flex-wrap items-center justify-center gap-x-2 gap-y-1">
              {pulls.slice(0, -1).reverse().map(p => {
                const { icon: PullGlyph, tone } = look(p);
                return <span key={`${p.repo}-${p.number}`} className={`${refLine} ${tone}`}>
                  <Icon icon={PullGlyph} className="size-3.5" /><span className={numerals}>{p.number}</span><CIIndicator pull={p.pull} />
                </span>;
              })}
            </div>
          )}
        </HoverCard>
      )}
    </span>
  );
}
