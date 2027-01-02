import { ArrowCounterClockwise, CheckCircle, GitMerge, GitPullRequest, Warning } from "@phosphor-icons/react";
import { Icon } from "../../components/icon";
import { Button, focusRing, focusRingInset } from "../../components/ui";
import { useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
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
// On phones the actions are as tall as a finger needs; with a mouse they fit the row.
// They stay focusable while sending, so the keyboard does not lose its place.
const actionButton = `aria-disabled:opacity-50 sm:h-6 sm:px-2 sm:py-0 sm:text-xs ${focusRing}`;
const actionIcon = `aria-disabled:opacity-50 min-w-11 !px-0 text-slate-500 sm:h-6 sm:min-w-6 sm:py-0 dark:text-text-secondary ${focusRing}`;

// caption says which thread a pull request comes from, in a list of several.
export function ThreadPull({ pr, history, visible = true, caption, onActed }: { pr: CardPull; history: boolean; visible?: boolean; caption?: string; onActed?: () => void }) {
  const qc = useQueryClient();
  const [armed, setArmed] = useState<Action>();
  // A confirmation asked for one state says nothing about the next.
  useEffect(() => setArmed(undefined), [pr.state]);
  // An action changes which buttons the row has. When the focused one goes
  // away, the focus stays in the row: on another action or on the link.
  const row = useRef<HTMLDivElement>(null);
  const focused = useRef<Element | null>(null);
  useLayoutEffect(() => {
    if (!focused.current || focused.current.isConnected || document.activeElement !== document.body) return;
    const next = row.current?.querySelector<HTMLElement>("[data-pull-actions] button") ?? row.current?.querySelector<HTMLElement>("a");
    focused.current = next ?? null;
    next?.focus();
  });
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
  // Without a repository there is nowhere to send the actions or the link.
  const title = pr.title || full?.title || pr.repo || "Repositorio desconocido";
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
    if (act.isPending) return;
    if (armed === type) {
      setArmed(undefined);
      act.mutate(type);
    } else {
      act.reset();
      setArmed(type);
    }
  };
  const heading = <><Icon icon={Glyph} aria-label={status} className={`mt-0.5 size-4 shrink-0 ${glyphTone}`} />
    <span className="min-w-0">
      <span className="line-clamp-2 break-words text-sm font-medium leading-5">{title}</span>
      {caption && <span className="block truncate text-xs text-slate-500 dark:text-muted">{caption}</span>}
    </span></>;
  const link = `flex items-start gap-2.5 rounded-md ${caption ? "max-sm:min-h-11" : ""}`;
  return <div ref={row} onFocus={(e) => { focused.current = e.target; }} onBlur={(e) => { if (e.target.isConnected) focused.current = null; }}
    className="rounded-lg px-1.5 py-1.5 hover:bg-slate-100 dark:hover:bg-raised">
    {route ? <Link to="/github/$owner/$repo/$kind/$number" params={route} title={caption ? `${title} · ${caption}` : title}
      className={`${link} hover:underline ${focusRingInset}`}>{heading}</Link> : <div className={link}>{heading}</div>}
    <div className="ml-[1.625rem] flex min-h-6 flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-500 dark:text-muted">
      <span className="tabular-nums" title={`${pr.repo} · ${status}`}>#{pr.number}</span>
      {warning && <span title={warning}><Icon icon={Warning} aria-label={warning} className="size-3.5 text-warning-text" /></span>}
      <CIIndicator pull={snapshot} showCount />
      {history && <span>Historial</span>}
      <div data-pull-actions className="ml-auto flex items-center gap-1">
        {secondary.map(type => {
          const { Icon: ActionIcon, label } = actions[type];
          const isArmed = armed === type;
          // One element in both states: replacing it would drop the keyboard focus.
          return <Button key={type} variant={isArmed ? "ghost" : "bare"} aria-disabled={act.isPending || undefined}
            className={isArmed ? actionButton : actionIcon} onClick={() => trigger(type)}
            title={isArmed ? `Pulsa otra vez para ${label.toLowerCase()}` : label}
            aria-label={isArmed ? `Confirmar ${label.toLowerCase()} #${pr.number}` : `${label} #${pr.number}`}>
            {isArmed ? "Confirmar" : <Icon icon={ActionIcon} className="size-3.5" />}
          </Button>;
        })}
        {primary && <Button variant={primary === "merge" ? "merge" : "ghost"} aria-disabled={act.isPending || undefined} className={actionButton} onClick={() => trigger(primary)}
          title={armed === primary ? `Pulsa otra vez para ${actions[primary].label.toLowerCase()}` : actions[primary].label}
          aria-label={armed === primary ? `Confirmar ${actions[primary].label.toLowerCase()} #${pr.number}` : `${actions[primary].label} #${pr.number}`}>
          {armed === primary ? "Confirmar" : actions[primary].short}
        </Button>}
      </div>
    </div>
    {act.error && <p role="alert" className="ml-[1.625rem] break-words text-xs text-danger-text">{act.error.message}</p>}
  </div>;
}
