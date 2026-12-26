import { ArrowCounterClockwise, Check, CheckCircle, Clock, GitMerge, GitPullRequest, Warning, XCircle } from "@phosphor-icons/react";
import { Icon } from "../../components/icon";
import { useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { type ReactNode, useEffect, useState } from "react";
import { useGithubAct, useGithubDetail } from "../../api/queries/github";
import { qk } from "../../api/queries/keys";
import type { CardPull } from "../../api/types.gen";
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
  ready: `${primaryBase} bg-emerald-600/15 text-emerald-700 ring-1 ring-inset ring-emerald-600/30 hover:bg-emerald-600/25 dark:bg-emerald-500/15 dark:text-emerald-300 dark:ring-emerald-500/30 dark:hover:bg-emerald-500/25`,
  merge: `${primaryBase} bg-emerald-600 text-white shadow-xs hover:bg-emerald-700 dark:bg-emerald-600 dark:text-white dark:hover:bg-emerald-500`,
};

export function ThreadPull({ pr, history, visible = true, children }: { children?: ReactNode; pr: CardPull; history: boolean; visible?: boolean }) {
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
  const full = detail.data?.pull;
  const title = pr.title || full?.title || pr.repo;
  const state = pr.state === "unknown" && full ? (full.draft ? "draft" : full.state.toLowerCase()) : pr.state;
  const merged = state === "merged", closed = state === "closed", draft = state === "draft";
  const Glyph = merged ? GitMerge : GitPullRequest;
  const tone = merged ? "text-purple-500" : closed ? "text-red-500" : state === "open" ? "text-emerald-500" : "text-slate-400";
  const status = merged ? "Fusionada" : closed ? "Cerrada" : draft ? "Borrador" : state === "open" ? "Abierta" : "Sin estado";
  const ci = pr.ci || full?.ci;
  const conflict = (pr.mergeable || full?.mergeable) === "CONFLICTING";
  const changes = (pr.review_decision || full?.review_decision) === "CHANGES_REQUESTED";
  const failed = pr.ci_failed || full?.ci_failed || ci === "FAILURE" || ci === "ERROR";
  const pending = pr.ci_pending || full?.ci_pending || ci === "PENDING" || ci === "EXPECTED";
  const checks = conflict || changes ? { Icon: Warning, label: conflict ? "Conflictos" : "Cambios solicitados", tone: "text-orange-500" }
    : failed ? { Icon: XCircle, label: "CI fallido", tone: "text-red-500" }
    : pending ? { Icon: Clock, label: "CI en curso", tone: "text-amber-500" }
    : ci === "SUCCESS" ? { Icon: CheckCircle, label: "CI correcto", tone: "text-emerald-500" } : null;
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
  const heading = <><Icon icon={Glyph} aria-label={status} className={`mt-0.5 size-4 shrink-0 ${tone}`} />
    <span className="line-clamp-2 min-w-0 break-words text-sm font-medium leading-5">{title}</span></>;
  const link = "flex min-w-0 flex-1 items-start gap-2.5";
  return <div className="rounded-lg px-1.5 py-1.5 transition-colors hover:bg-slate-100 dark:hover:bg-raised">
    <div className="flex items-start gap-1">
      {route ? <Link to="/github/$owner/$repo/$kind/$number" params={route} title={title}
      className={`${link} hover:underline`}>{heading}</Link> : <div className={link}>{heading}</div>}
      {children}
    </div>
    <div className="ml-[1.625rem] flex min-h-6 items-center gap-2 text-xs text-slate-500 dark:text-muted">
      <span className="tabular-nums" title={`${pr.repo} · ${status}`}>#{pr.number}</span>
      {checks && <span title={checks.label}><Icon icon={checks.Icon} aria-label={checks.label} className={`size-3.5 ${checks.tone}`} /></span>}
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
    {act.error && <p role="alert" className="ml-[1.625rem] break-words text-xs text-red-500">{act.error.message}</p>}
  </div>;
}
