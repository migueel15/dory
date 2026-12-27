import { Archive,Chats,CheckCircle,CircleDashed,CircleNotch,Clock,FileDashed,FileText,GitMerge,GitPullRequest,Prohibit,Warning,XCircle } from "@phosphor-icons/react";
import { Icon } from "../../components/icon";
import { useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { memo,useId,useLayoutEffect,useRef,useState } from "react";
import { useThreadActivity } from "../../api/activity";
import { type BoardCard,type Pull,type Thread } from "../../api/client";
import { useGithubAct } from "../../api/queries/github";
import { useMesh,useNode,useProjects } from "../../api/queries/hooks";
import { qk } from "../../api/queries/keys";
import { EnvIcon } from "../../components/env-icon";
import { ProjectIcon } from "../../components/project-icon";
import { Tip,useArm } from "../github/github-ui";
import { GAP,MORE_H,PAD,ago,archivedThreadsCount,lastActivity,status } from "./card-layout";
import { slot } from "./card-status";

const MOBILE_PAGE = 5;

function PullSummary({ c }: { c: BoardCard }) {
  const count = (state: string) => c.pulls.filter(p => p.state === state).length;
  const merged = count("merged");
  const label = [
    `${merged} de ${c.pulls.length} PRs fusionadas`,
    count("open") && `Abiertas: ${count("open")}`,
    count("draft") && `En borrador: ${count("draft")}`,
    count("closed") && `Cerradas: ${count("closed")}`,
    count("unknown") && `Sin estado: ${count("unknown")}`,
  ].filter(Boolean).join(" · ");
  return <span className={`${PILL} tabular-nums`} title={label} aria-label={label}>
    <Icon icon={GitPullRequest} aria-hidden className="size-3.5" />{merged}/{c.pulls.length}
  </span>;
}

// ColumnCards shows the cards that fit in the visible height on desktop, and pages by 5 cards on mobile.
// On desktop it measures the real height of each card in a hidden copy, so cards with less content leave room for more.
export function ColumnCards({ list, all, onExpand, card }: { list: BoardCard[]; all: boolean; onExpand: () => void; card: (c: BoardCard) => React.ReactNode }) {
  const zone = useRef<HTMLDivElement>(null);
  const probe = useRef<HTMLDivElement>(null);
  const [isDesktop, setIsDesktop] = useState(() => window.matchMedia("(min-width: 640px)").matches);
  const [fit, setFit] = useState(Infinity);
  const [mobileLimit, setMobileLimit] = useState(MOBILE_PAGE);
  // A column cannot show more than a screenful, so measuring the first cards is enough.
  const probed = list.slice(0, 40);
  const key = probed.map((c) => `${c.id}:${c.title}:${c.column}:${c.threads.length}:${c.pr_number}:${c.pulls?.length}:${c.has_plan}:${c.labels?.length}:${c.reason ?? ""}:${c.blockers.length}:${c.pull?.ci ?? ""}`).join("|");
  useLayoutEffect(() => {
    const z = zone.current, p = probe.current;
    const desktop = window.matchMedia("(min-width: 640px)");
    const measure = () => {
      setIsDesktop(desktop.matches);
      if (!z || !p || !desktop.matches || all) return setFit(Infinity);
      const avail = z.clientHeight - PAD * 2;
      const hs = Array.from(p.children).map((e) => (e as HTMLElement).offsetHeight);
      let used = 0, n = 0;
      for (const h of hs) {
        const next = used + (n ? GAP : 0) + h;
        if (next > avail) break;
        used = next;
        n++;
      }
      if (n >= list.length) return setFit(Infinity);
      // Keep room for the "+N más" button.
      while (n > 1 && used + GAP + MORE_H > avail) { n--; used -= hs[n] + (n ? GAP : 0); }
      setFit(Math.max(1, n));
    };
    measure();
    const ro = new ResizeObserver(measure);
    if (z) ro.observe(z);
    if (p) ro.observe(p);
    desktop.addEventListener("change", measure);
    return () => { ro.disconnect(); desktop.removeEventListener("change", measure); };
  }, [key, all, list.length, isDesktop]); // eslint-disable-line react-hooks/exhaustive-deps
  const shown = isDesktop
    ? (fit === Infinity || all ? list : list.slice(0, fit))
    : list.slice(0, mobileLimit);
  const remaining = list.length - shown.length;
  return (
    <div ref={zone} className={`relative flex min-h-0 flex-1 flex-col gap-2 p-2 ${all ? "overflow-y-auto" : "sm:overflow-hidden"}`}>
      {shown.map(card)}
      {remaining > 0 && (
        <button
          type="button"
          onClick={isDesktop ? onExpand : () => setMobileLimit((n) => n + MOBILE_PAGE)}
          className="shrink-0 rounded-lg border border-dashed border-slate-300 py-1.5 text-xs font-medium text-slate-500 hover:bg-slate-50 dark:border-border-strong dark:text-muted dark:hover:bg-raised"
        >
          {isDesktop ? `+${remaining} más` : `Ver más (${remaining})`}
        </button>
      )}
      {!all && isDesktop && <div ref={probe} aria-hidden="true" className="pointer-events-none invisible absolute inset-x-0 top-0 flex flex-col gap-2 p-2 max-sm:hidden">{probed.map(card)}</div>}
    </div>
  );
}

// MergeButton merges the card's pull request using the repository's allowed merge method, asking for a second click first.
export function MergeButton({ pull }: { c?: BoardCard; pull: Pick<Pull,"repo" | "number"> }) {
  const qc = useQueryClient();
  const merge = useGithubAct<void>(pull.repo, "pulls", pull.number, () => ({ type: "merge" }), {
    onSettled: () => qc.invalidateQueries({ queryKey: qk.board() }),
  });
  const [armed, click] = useArm(() => merge.mutate());
  return (
    <button type="button" draggable={false} disabled={merge.isPending} title={merge.error ? merge.error.message : "Fusionar pull request"}
      onClick={(e) => { e.stopPropagation(); click(); }}
      className={`inline-flex shrink-0 items-center gap-1 rounded-md px-2.5 py-1.5 text-xs font-medium text-white disabled:opacity-50 ${merge.error ? "bg-red-600 hover:bg-red-700" : "bg-emerald-600 hover:bg-emerald-700"}`}>
      <Icon icon={GitMerge} aria-hidden="true" className="size-3.5" />{merge.isPending ? "Fusionando…" : armed ? "¿Confirmar?" : "Merge"}
    </button>
  );
}

// MarkReadyButton marks a draft pull request ready for review, asking for a second click first.
export function MarkReadyButton({ pull }: { pull: Pick<Pull,"repo" | "number"> }) {
  const qc = useQueryClient();
  const ready = useGithubAct<void>(pull.repo, "pulls", pull.number, () => ({ type: "ready" }), {
    onSettled: () => qc.invalidateQueries({ queryKey: qk.board() }),
  });
  const [armed, click] = useArm(() => ready.mutate());
  return (
    <button type="button" draggable={false} disabled={ready.isPending} title={ready.error ? ready.error.message : "Marcar pull request como lista para revisión"}
      onClick={(e) => { e.stopPropagation(); click(); }}
      className={`inline-flex shrink-0 items-center gap-1 rounded-md px-2.5 py-1.5 text-xs font-medium text-white disabled:opacity-50 ${ready.error ? "bg-red-600 hover:bg-red-700" : "bg-indigo-600 hover:bg-indigo-700"}`}>
      <Icon icon={GitPullRequest} aria-hidden="true" className="size-3.5" />{ready.isPending ? "Marcando…" : armed ? "¿Confirmar?" : "Marcar Ready"}
    </button>
  );
}

// linkedAt is when the thread was assigned to its task.
export const linkedAt = (t: Thread) => t.task_linked_at ?? t.created_at;

// Avatar is a GitHub user's picture with its review state: green approved, amber pending, red changes requested.
export function Avatar({ login, state }: { login: string; state: "approved" | "pending" | "changes" }) {
  const [failed, setFailed] = useState(false);
  const dot = state === "approved" ? "bg-emerald-500" : state === "changes" ? "bg-red-500" : "bg-amber-400";
  const label = state === "approved" ? "aprobó" : state === "changes" ? "pidió cambios" : "review pendiente";
  return (
    <span className="relative inline-block size-5 shrink-0" title={`${login} · ${label}`}>
      {failed
        ? <span className="grid size-5 place-items-center rounded-full bg-slate-200 text-[10px] font-semibold uppercase text-slate-600 dark:bg-hover dark:text-text-secondary">{login[0]}</span>
        : <img src={`https://github.com/${login}.png?size=40`} alt={login} loading="lazy" draggable={false} onError={() => setFailed(true)} className="size-5 rounded-full bg-slate-200 dark:bg-hover" />}
      <span className={`absolute -bottom-0.5 -right-0.5 size-2 rounded-full ring-2 ring-white dark:ring-raised ${dot}`} />
    </span>
  );
}

export const PILL = "inline-flex shrink-0 items-center gap-1.5 rounded-full border border-slate-200 px-2 py-0.5 text-slate-700 dark:border-white/10 dark:text-text-secondary";

// REF_STATE is how each state of an issue or pull request looks.
export const REF_STATE = {
  issues: {
    open: { label: "Abierta", Icon: CircleDashed, tone: "text-emerald-600 dark:text-emerald-400" },
    closed: { label: "Cerrada", Icon: CheckCircle, tone: "text-purple-500" },
    cancelled: { label: "Cancelada", Icon: Prohibit, tone: "text-slate-500 dark:text-muted" },
  },
  pulls: {
    open: { label: "Abierta", Icon: GitPullRequest, tone: "text-emerald-600 dark:text-emerald-400" },
    draft: { label: "Borrador", Icon: GitPullRequest, tone: "text-slate-500 dark:text-muted" },
    merged: { label: "Fusionada", Icon: GitMerge, tone: "text-purple-500" },
    closed: { label: "Cerrada", Icon: GitPullRequest, tone: "text-red-600 dark:text-red-400" },
    conflict: { label: "Con conflictos", Icon: Warning, tone: "text-red-600 dark:text-red-400" },
    failing: { label: "CI fallido", Icon: XCircle, tone: "text-red-600 dark:text-red-400" },
    running: { label: "CI en curso", Icon: Clock, tone: "text-amber-500" },
  },
};

// RefPill goes to the issue or pull request inside Dory's GitHub view; its icon and color show the state, its tooltip names it.
export function RefPill({ repo, kind, number, state, title }: { repo?: string; kind: "issues" | "pulls"; number: number; state?: string; title?: string }) {
  const known = state ? (REF_STATE[kind] as Record<string, (typeof REF_STATE)["issues"]["open"]>)[state] : undefined;
  const RefIcon = known?.Icon ?? (kind === "issues" ? CircleDashed : GitPullRequest);
  const label = `${kind === "pulls" ? "Pull request" : "Issue"} #${number}${known ? ` · ${known.label}` : ""}`;
  const tip = title ? `${title}\n${label}` : label;
  const m = repo?.match(/^([\w.-]+)\/([\w.-]+)$/);
  const body = <><Icon icon={RefIcon} aria-hidden="true" className={`size-3.5 shrink-0 ${known?.tone ?? ""}`} />#{number}</>;
  if (!m) return <span className={PILL} title={tip}>{body}</span>;
  return <Link to="/github/$owner/$repo/$kind/$number" params={{ owner: m[1], repo: m[2], kind, number: String(number) }} draggable={false} title={tip} aria-label={tip} className={`${PILL} no-underline hover:bg-slate-100 dark:hover:bg-white/5`}>{body}</Link>;
}

// Reviewers shows who reviewed the pull request and who still has to.
export function Reviewers({ pull }: { pull: Pull }) {
  const people = [
    ...(pull.approved_by ?? []).map((l) => ({ login: l, state: "approved" as const })),
    ...(pull.changes_by ?? []).map((l) => ({ login: l, state: "changes" as const })),
    ...pull.review_requests.map((l) => ({ login: l, state: "pending" as const })),
  ];
  if (!people.length) return null;
  const shown = people.slice(0, 4);
  return (
    <span className="ml-auto flex min-w-0 items-center -space-x-1">
      {shown.map((p) => <Avatar key={p.login} {...p} />)}
      {people.length > shown.length && <span className="pl-2 text-xs text-slate-500 dark:text-muted">+{people.length - shown.length}</span>}
    </span>
  );
}

// ThreadEnv draws the environment a thread runs in, which may be a peer of this node.
export function ThreadEnv({ nodeId, className }: { nodeId: string; className: string }) {
  const node = useNode({ staleTime: 60_000 });
  const mesh = useMesh({ staleTime: 60_000 });
  const self = node.data?.node;
  const peer = mesh.data?.peers.find((p) => p.id === nodeId);
  const env = self && nodeId === self.id ? self : peer?.info.node;
  return <EnvIcon icon={env?.icon} os={env?.os} name={env?.name ?? peer?.name ?? `entorno ${nodeId.slice(0, 8)}`} className={className} />;
}

// ThreadRow links to the latest thread and, with more than one, opens a menu with all of them.
export function ThreadRow({ threads, archived = 0 }: { threads: Thread[]; archived?: number }) {
  const id = useId();
  const menu = useRef<HTMLDivElement>(null);
  const sorted = [...threads].sort((a, b) => linkedAt(b).localeCompare(linkedAt(a)));
  const t = sorted[0];
  const total = threads.length + archived;
  const working = threads.filter(t => t.status === "working").length;
  const waiting = threads.filter(t => t.status === "waiting" || (t.pending_questions ?? 0) > 0 || t.status === "error").length;
  const label = `${working} de ${total} hilos trabajando · Requieren atención: ${waiting} · Archivados: ${archived}`;
  const count = <><Icon icon={Chats} aria-hidden className="size-3.5" />{working}/{total}</>;
  const counter = "inline-flex shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 font-medium tabular-nums text-slate-500 dark:text-muted";
  const place = (e: React.MouseEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    const r = e.currentTarget.getBoundingClientRect();
    const el = menu.current;
    if (!el) return;
    el.style.top = `${r.bottom + 6}px`;
    el.style.left = `${Math.max(12, Math.min(r.left, window.innerWidth - 300))}px`;
  };
  const link = "inline-flex min-w-0 items-center text-slate-600 no-underline dark:text-text-secondary";
  return (
    <div className="flex items-center gap-1.5 text-xs" onClick={(e) => e.stopPropagation()}>
      <Link to="/threads/$threadId" params={{ threadId: t.id }} title={t.title} draggable={false} className={`${link} gap-2 rounded-md border border-slate-200 px-1.5 py-0.5 hover:bg-slate-100 dark:border-white/10 dark:hover:bg-white/5`}>
        <ThreadEnv nodeId={t.node_id} className="size-4 shrink-0" />
        <span className="min-w-0 truncate">{t.model || t.provider}</span>
        <ThreadDot t={t} />
      </Link>
      {sorted.length === 1 && archived > 0 && <span title={label} aria-label={label} className={counter}>{count}</span>}
      {sorted.length > 1 && (<>
        <button type="button" popoverTarget={id} onClick={place} title={label} aria-label={`Ver los ${sorted.length} hilos sin archivar · ${label}`}
          className={`${counter} hover:bg-slate-100 dark:hover:bg-white/5`}>{count}</button>
        <div ref={menu} id={id} popover="auto" role="menu" className="fixed m-0 w-72 rounded-xl border border-slate-200 bg-white p-1 text-slate-900 shadow-xl dark:border-border-strong dark:bg-surface dark:text-white">
          {sorted.map((x) => (
            <Link key={x.id} to="/threads/$threadId" params={{ threadId: x.id }} role="menuitem" className="flex items-center gap-2 rounded-md px-2.5 py-2 text-sm text-inherit no-underline hover:bg-slate-100 dark:hover:bg-raised">
              <ThreadDot t={x} />
              <ThreadEnv nodeId={x.node_id} className="size-4 shrink-0" />
              <span className="min-w-0 flex-1"><span className="block truncate">{x.model || x.provider}</span><span className="block truncate text-xs text-slate-500 dark:text-muted">{x.title || "Hilo"}</span></span>
              <span className="shrink-0 text-xs text-slate-500 dark:text-muted">{ago(linkedAt(x))}</span>
            </Link>
          ))}
        </div>
      </>)}
    </div>
  );
}

const NEEDS_YOU_REASON: Record<string, string> = {
  waiting_thread: "Hilo esperando respuesta",
  error_thread: "Hilo con error",
  idle_thread: "Requiere tu acción",
  ready_to_validate: "Lista para validar",
  plan_pending: "Plan pendiente de aprobar",
  implemented_no_pr: "Implementación sin PR",
  ci_failed: "CI fallido",
  merge_conflicts: "Conflictos de merge",
  changes_requested: "Cambios pedidos",
  pr_closed_unmerged: "PR cerrada sin mergear",
  unknown_pull: "Estado de PR pendiente",
  issue_open_pulls_merged: "Issue abierta con PRs mergeadas",
};

// pullState adds to an open or draft pull request what is wrong or pending in it.
export function pullState(state?: string, ci?: string, mergeable?: string) {
  if (state !== "open" && state !== "draft") return state;
  if (mergeable === "CONFLICTING") return "conflict";
  if (ci === "FAILURE" || ci === "ERROR") return "failing";
  if (state === "open" && (ci === "PENDING" || ci === "EXPECTED")) return "running";
  return state;
}

// PlanPill says the task has a plan: grey while it is only written, green once accepted.
function PlanPill({ accepted }: { accepted: boolean }) {
  const PlanIcon = accepted ? FileText : FileDashed;
  const label = accepted ? "Plan aceptado" : "Plan sin aceptar";
  return <span title={label} aria-label={label} className={accepted ? `${PILL} !border-emerald-500/40 bg-emerald-500/10 !text-emerald-700 dark:!text-emerald-400` : PILL}><Icon icon={PlanIcon} aria-hidden="true" className="size-3.5 shrink-0" />Plan</span>;
}

// TaskPills are the issue, pull requests and plan of a task, as the card and its detail show them.
export function TaskPills({ c }: { c: BoardCard }) {
  const repo = c.pull?.repo ?? c.repo;
  const issueNum = c.number ?? c.issue_number;
  const pulls = c.pulls ?? [];
  // Only the issue the task comes from carries its state.
  const issueState = c.source !== "github" || issueNum !== c.number ? undefined : c.external_state === "closed" && c.state_reason?.toLowerCase() === "not_planned" ? "cancelled" : c.external_state;
  // The card carries the full data of one pull request; the others only their summary.
  const full = (number: number, from?: string) => (c.pull?.number === number && (!from || c.pull.repo === from) ? c.pull : undefined);
  const number = c.pr_number ?? c.pull?.number;
  return (
    <>
      {issueNum && <RefPill repo={repo} kind="issues" number={issueNum} state={issueState} title={c.source === "github" && issueNum === c.number ? c.title : undefined} />}
      {pulls.length > 1 ? <PullSummary c={c} /> : pulls.length > 0 ? (
        pulls.map((p) => <RefPill key={`${p.repo}#${p.number}`} repo={p.repo || repo} kind="pulls" number={p.number} state={pullState(p.state, p.ci, p.mergeable || full(p.number, p.repo)?.mergeable)} title={p.title || full(p.number, p.repo)?.title} />)
      ) : number ? (
        <RefPill repo={repo} kind="pulls" number={number} state={pullState(c.pr_state ?? (c.pull?.draft ? "draft" : undefined), full(number)?.ci, full(number)?.mergeable)} title={full(number)?.title} />
      ) : null}
      {(c.has_plan || c.plan_accepted) && <PlanPill accepted={c.plan_accepted} />}
    </>
  );
}

// TaskCard has the height its content needs. Every row is separated by the same gap, and the footer divider uses the card's border color.
export const TaskCard = memo(function TaskCard({ c, byThread, onOpen, onDrag, onMenu }: { c: BoardCard; byThread?: boolean; onOpen: (c: BoardCard) => void; onDrag: (c: BoardCard) => void; onMenu: (c: BoardCard, x: number, y: number) => void }) {
  const s = slot(c);
  const st = status(c);
  const project = useProjects({ staleTime: 60_000 }).data?.find((p) => p.id === c.project_id);
  const working = c.blockers.length === 0 ? c.threads.filter((t) => t.status === "working").sort((a, b) => (b.last_activity_at ?? b.updated_at).localeCompare(a.last_activity_at ?? a.updated_at))[0] : undefined;
  const activity = useThreadActivity(working?.id);
  const planning = !!working && (c.reason === "planning" || c.threads.filter((t) => t.status === "working").every((t) => t.kind === "plan"));
  const merge = c.column === "ready_to_merge" && !!c.pull;
  const markReady = c.column === "needs_you" && c.reason === "ready_to_validate" && !!c.pull?.draft;
  const failed = c.threads.some((t) => t.status === "error") || c.pull?.ci === "FAILURE" || c.pull?.ci === "ERROR" || c.pull?.mergeable === "CONFLICTING" || (c.pulls ?? []).some((p) => (p.state === "open" || p.state === "draft") && (p.ci === "FAILURE" || p.ci === "ERROR" || (p.ci_failed ?? 0) > 0 || p.mergeable === "CONFLICTING"));
  const reasonText = c.column === "needs_you" && c.reason ? NEEDS_YOU_REASON[c.reason] : undefined;
  const footText = reasonText ?? (working ? (planning ? (activity ? `Planificando · ${activity}` : "Planificando") : activity ?? st.text) : st.text);
  return (
    <div draggable={!byThread} onDragStart={() => onDrag(c)} onClick={() => onOpen(c)} onContextMenu={(e) => { if (byThread) return; e.preventDefault(); onMenu(c, e.clientX, e.clientY); }}
      className={`flex shrink-0 ${byThread ? "cursor-pointer" : "cursor-grab"} flex-col overflow-hidden rounded-lg border bg-white text-sm shadow-sm dark:bg-raised dark:shadow-black/40 ${failed ? "border-red-400 dark:border-red-500/60" : "border-slate-300 dark:border-white/10"}`}>
      <div className="flex flex-col gap-2 p-2.5">
        <div className="flex items-start gap-2">
          <span className="mt-0.5 grid size-4 shrink-0 place-items-center" title={s.label} aria-label={s.label}>{s.icon}</span>
          <span className="line-clamp-2 min-w-0 font-semibold leading-tight">
            {c.title}
          </span>
        </div>
        {c.labels && c.labels.length > 0 && (
          <div className="flex flex-wrap items-center gap-1 text-[11px]">
            {c.labels.slice(0, 3).map((lbl) => {
              const hex = c.label_colors?.[lbl];
              return (
                <span key={lbl} style={hex ? { borderColor: `#${hex}55`, backgroundColor: `#${hex}18` } : undefined}
                  className="rounded border border-slate-200 px-1.5 py-0.5 text-slate-700 dark:border-white/10 dark:text-text-secondary">
                  {lbl}
                </span>
              );
            })}
          </div>
        )}
        {(c.number || c.issue_number || c.pr_number || (c.pulls?.length ?? 0) > 0 || c.has_plan || c.plan_accepted) && (
          <div className="flex flex-wrap items-center gap-2 text-xs" onClick={(e) => e.stopPropagation()}>
            <TaskPills c={c} />
            {c.pull && <Reviewers pull={c.pull} />}
          </div>
        )}
        {byThread ? <span className="truncate text-xs text-slate-500 dark:text-muted">{c.parent_title || "Sin tarea"} · {c.threads[0]?.provider}</span>
          : c.threads.length > 0 ? <ThreadRow threads={c.threads} archived={archivedThreadsCount(c)} />
          : archivedThreadsCount(c) > 0 && <span className="inline-flex items-center gap-1 text-xs text-slate-500 dark:text-muted" title="Hilos archivados">
              <Icon icon={Archive} aria-hidden className="size-3.5" />{archivedThreadsCount(c)}
            </span>}
      </div>
      <div className={`flex shrink-0 items-center gap-2 border-t border-slate-300 px-2.5 text-xs dark:border-white/10 ${merge || markReady ? "py-2.5" : "py-2"}`}>
        <span key={footText} className={`notif-in inline-flex min-w-0 flex-1 items-center gap-1.5 font-medium ${st.cls}`} title={footText}>{st.busy && !working && <Icon icon={CircleNotch} aria-hidden="true" className="size-3 shrink-0 animate-spin" />}<span className="truncate">{footText}</span></span>
        <span className="shrink-0 text-slate-500 dark:text-muted">{ago(lastActivity(c))}</span>
        {project && <Tip text={project.name}><span aria-label={project.name} className="inline-grid shrink-0 place-items-center"><ProjectIcon project={project} /></span></Tip>}
        {merge && c.pull && <MergeButton c={c} pull={c.pull} />}
        {markReady && c.pull && <MarkReadyButton pull={c.pull} />}
      </div>
    </div>
  );
});

// ThreadDot is the v1 colored dot of a thread's state.
export function ThreadDot({ t }: { t: Thread }) {
  const status = t.status;
  const d = t.state_stale ? { label: "Sin conexión", color: "bg-slate-400", pulse: false }
    : status === "error" ? { label: "Error", color: "bg-red-500", pulse: false }
    : status === "waiting" ? { label: "Te necesita", color: "bg-amber-500", pulse: true }
    : status === "working" ? { label: "Trabajando", color: "bg-blue-500", pulse: true }
    : t.unread ? { label: "Terminado, sin leer", color: "bg-emerald-500", pulse: false }
    : { label: "Inactivo", color: "bg-slate-400", pulse: false };
  return <span role="img" title={d.label} aria-label={d.label} className={`size-2 shrink-0 rounded-full ${d.color} ${d.pulse ? "motion-safe:animate-pulse" : ""}`} />;
}

