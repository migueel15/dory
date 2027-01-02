import { ArrowCounterClockwise, Check, CheckCircle, GitMerge, GitPullRequest, Warning } from "@phosphor-icons/react";
import { Icon } from "../../components/icon";
import { useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { useGithubAct, useGithubDetail } from "../../api/queries/github";
import { qk } from "../../api/queries/keys";
import type { CardPull } from "../../api/types.gen";
import { CIIndicator, ciStatus, GitPullRequestClosed, GitPullRequestDraft } from "../github/ci";
import { githubRoute } from "../../components/refs";

const actions = {
  ready: { label: "Marcar lista", short: "Lista", Icon: CheckCircle },
  draft: { label: "Pasar a borrador", short: "Borrador", Icon: GitPullRequest },
  merge: { label: "Mergear", short: "Mergear", Icon: GitMerge },
  reopen_pull: { label: "Reabrir", short: "Reabrir", Icon: ArrowCounterClockwise },
};
type Action = keyof typeof actions;
const secondaryButton = "inline-flex h-6 min-w-6 shrink-0 items-center justify-center gap-1 rounded-md px-1 text-slate-500 transition-colors hover:bg-slate-200 hover:text-slate-900 disabled:opacity-40 dark:text-muted dark:hover:bg-white/10 dark:hover:text-white";
const secondaryArmed = "inline-flex h-6 shrink-0 items-center gap-1 rounded-md bg-slate-200 px-2 text-xs font-medium text-slate-900 transition-colors hover:bg-slate-300 disabled:opacity-40 dark:bg-white/15 dark:text-white dark:hover:bg-white/25";
const primaryBase = "inline-flex h-6 shrink-0 items-center gap-1 rounded-md px-2 text-xs font-medium transition-colors disabled:opacity-40";
const primaryStyles: Record<"ready" | "merge", string> = {
  ready: `${primaryBase} bg-success-subtle text-success-text ring-1 ring-inset ring-success-border hover:bg-success-subtle dark:hover:bg-success-subtle`,
  merge: `${primaryBase} bg-success text-white shadow-xs hover:bg-success dark:text-white dark:hover:bg-success`,
};

// caption says which thread a pull request comes from, in a list of several.
export function ThreadPull({ pr, history, visible = true, caption, onActed }: { pr: CardPull; history: boolean; visible?: boolean; caption?: string; onActed?: () => void }) {
  const qc = useQueryClient();
  const [armed, setArmed] = useState<Action>();
  useEffect(() => {
    if (!visible) { setArmed(undefined); return; }
    if (!armed) return;
    const t = setTimeout(() => setArmed(undefined), 3000);
    return () => clearTimeout(t);
  }, [armed, visible]);
  const route = githubRoute(`https://github.com/${pr.repo}/pull/${pr.number}`);
  // Terminal PRs can be absent from the open overview. Only load visible rows.
  const detail = useGithubDetail(pr.repo, "pulls", pr.number, {
    enabled: visible && !!route && !pr.title, staleTime: 60_000, retry: false,
  });
  const full = pr.title ? undefined : detail.data?.pull;
  const title = pr.title || full?.title || pr.repo;
  const state = pr.state === "unknown" && full ? (full.draft ? "draft" : full.state.toLowerCase()) : pr.state;
  const merged = state === "merged", closed = state === "closed", draft = state === "draft";
  const Glyph = merged ? GitMerge : closed ? GitPullRequestClosed : draft ? GitPullRequestDraft : GitPullRequest;
  const status = merged ? "Fusionada" : closed ? "Cerrada" : draft ? "Borrador" : state === "open" ? "Abierta" : "Sin estado";
  // A disabled query can still return a previous detail. Use one snapshot
  // for every field, including zero pending checks and a new head without CI.
  const snapshot = full && pr.ci == null && pr.ci_pending == null && pr.ci_failed == null ? full : pr;
  const ci = ciStatus(snapshot);
  const conflict = snapshot?.mergeable === "CONFLICTING";
  const changes = snapshot?.review_decision === "CHANGES_REQUESTED";
  const reviewRequired = snapshot?.review_decision === "REVIEW_REQUIRED";
  const pending = state === "open" && (changes || reviewRequired || ci.running || ci.failed);
  const glyphTone = merged
    ? "text-merged-text"
    : closed || conflict
      ? "text-danger-text"
      : draft
        ? "text-slate-500 dark:text-muted"
        : pending
          ? "text-warning-text"
          : state === "open"
            ? "text-success-text"
            : "text-slate-500 dark:text-muted";
  const warning = conflict ? "Conflictos" : changes ? "Cambios solicitados" : undefined;
  const primary: "ready" | "merge" | undefined = !history && route
    ? (draft ? "ready" : state === "open" && !conflict && !changes ? "merge" : undefined)
    : undefined;
  const secondary: Action[] = [];
  if (!history && route) {
    if (closed) secondary.push("reopen_pull");
    if (state === "open") secondary.push("draft");
  }
  const act = useGithubAct<Action>(pr.repo, "pulls", pr.number, type => ({ type }), {
    onSuccess: async () => {
      onActed?.();
      await Promise.all([qk.board(), qk.card(), qk.github(), qk.githubDetail(pr.repo, "pulls", pr.number)]
        .map(queryKey => qc.invalidateQueries({ queryKey })));
    },
  });
  const trigger = (type: Action) => {
    if (armed === type) {
      setArmed(undefined);
      act.mutate(type);
    } else {
      act.reset();
      setArmed(type);
    }
  };
  const heading = <><Icon icon={Glyph} aria-label={status} className={`mt-0.5 size-4 shrink-0 ${glyphTone}`} />
    <span className="line-clamp-2 min-w-0 break-words text-sm font-medium leading-5">{title}</span></>;
  const link = "flex items-start gap-2.5";
  return <div className="rounded-lg px-1.5 py-1.5 transition-colors hover:bg-slate-100 dark:hover:bg-raised">
    {route ? <Link to="/github/$owner/$repo/$kind/$number" params={route} title={title}
      className={`${link} hover:underline`}>{heading}</Link> : <div className={link}>{heading}</div>}
    {caption && <p className="ml-[1.625rem] truncate text-xs text-slate-500 dark:text-muted" title={caption}>{caption}</p>}
    <div className="ml-[1.625rem] flex min-h-6 flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-500 dark:text-muted">
      <span className="tabular-nums" title={`${pr.repo} · ${status}`}>#{pr.number}</span>
      {warning && <span title={warning}><Icon icon={Warning} aria-label={warning} className="size-3.5 text-warning-text" /></span>}
      <CIIndicator pull={snapshot} showCount />
      {history && <span>Historial</span>}
      <div className="ml-auto flex items-center gap-1">
        {secondary.map(type => {
          const { Icon: ActionIcon, label } = actions[type];
          const isArmed = armed === type;
          return <button key={type} type="button" title={isArmed ? `Pulsa otra vez para ${label.toLowerCase()}` : label}
            aria-label={isArmed ? `Confirmar ${label.toLowerCase()} #${pr.number}` : `${label} #${pr.number}`} disabled={act.isPending}
            className={isArmed ? secondaryArmed : secondaryButton} onClick={() => trigger(type)}>
            {isArmed ? <><Icon icon={Check} className="size-3.5" />Confirmar</> : <Icon icon={ActionIcon} className="size-3.5" />}
          </button>;
        })}
        {primary && (() => {
          const { Icon: ActionIcon, label, short } = actions[primary];
          const isArmed = armed === primary;
          return <button type="button" title={isArmed ? `Pulsa otra vez para ${label.toLowerCase()}` : label}
            aria-label={isArmed ? `Confirmar ${label.toLowerCase()} #${pr.number}` : `${label} #${pr.number}`} disabled={act.isPending}
            className={primaryStyles[primary]} onClick={() => trigger(primary)}>
            {isArmed ? <><Icon icon={Check} className="size-3.5" />Confirmar</> : <><Icon icon={ActionIcon} className="size-3.5" />{short}</>}
          </button>;
        })()}
      </div>
    </div>
    {act.error && <p role="alert" className="ml-[1.625rem] break-words text-xs text-danger-text">{act.error.message}</p>}
  </div>;
}
