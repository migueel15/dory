import { Archive, CaretDown, Chats, CircleDashed, GitBranch, GitPullRequest, Warning } from "@phosphor-icons/react";
import { Icon } from "../../components/icon";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import type { Card, CardPull, Thread } from "../../api/types.gen";
import { ModelLogo } from "../../components/model-logo";
import { githubRoute } from "../../components/refs";
import { Select } from "../../components/ui";
import { CIIndicator, ciStatus } from "../github/ci";
import { MarkReadyButton, MergeButton, REF_STATE, ThreadDot, pullState } from "./task-card";

const muted = "text-slate-500 dark:text-muted";
const group = "divide-y divide-slate-200 rounded-xl border border-slate-200 dark:divide-border dark:border-border";
const hover = "hover:bg-slate-50 focus-within:bg-slate-50 dark:hover:bg-raised dark:focus-within:bg-raised";
const states: Record<string, string> = { working: "Trabajando", waiting: "Te necesita", error: "Error", idle: "Inactivo" };
const labels = { open: "Abiertas", draft: "En borrador", merged: "Fusionadas", closed: "Cerradas", unknown: "Sin estado" };
const key = (p: CardPull) => p.repo + "#" + p.number;

function pullLook(p: CardPull) {
  const state = pullState(p.state, p.mergeable);
  if (state === "open" && p.review_decision === "CHANGES_REQUESTED") {
    return { Icon: Warning, tone: "text-warning-text", label: "Cambios solicitados" };
  }
  return state && Object.hasOwn(REF_STATE.pulls, state)
    ? REF_STATE.pulls[state as keyof typeof REF_STATE.pulls]
    : { Icon: CircleDashed, tone: muted, label: "Sin estado" };
}

function PullRow({ p, actions, threads }: { p: CardPull; actions: boolean; threads?: Thread[] }) {
  const route = githubRoute(p.url || `https://github.com/${p.repo}/pull/${p.number}`);
  const { Icon: PullIcon, tone, label } = pullLook(p);
  const owners = threads?.filter(t => p.thread_ids?.includes(t.id)).map(t => t.title).join(", ");
  const ci = ciStatus(p);
  const canMerge = p.url && p.state === "open" && !ci.failed && !ci.running && p.mergeable !== "CONFLICTING" &&
    (p.review_decision === "APPROVED" || (!p.review_decision && !p.review_requests?.length));
  const title = p.title || key(p);
  const body = <>
    <Icon icon={PullIcon} aria-hidden className={`size-4 shrink-0 ${tone}`} />
    <span className="min-w-0 flex-1">
      <span className="block truncate text-sm font-medium">{title}</span>
      {(p.title || owners) && <span className={`mt-0.5 flex items-center gap-1 truncate text-xs ${muted}`}>
        {p.title && <span className="truncate">{key(p)}</span>}
        {owners && <><Icon icon={Chats} aria-hidden className="size-3.5 shrink-0" /><span className="truncate">{owners}</span></>}
      </span>}
    </span>
    <CIIndicator pull={p} />
    <span className={`shrink-0 text-xs ${tone} ${ci.visible ? "max-sm:sr-only" : ""}`}>{label}</span>
  </>;
  const row = "flex min-w-0 flex-1 basis-52 items-center gap-2.5 py-2.5";
  return <div className={`flex flex-wrap items-center gap-x-2 px-3 first:rounded-t-xl last:rounded-b-xl ${hover}`}>
    {route ? <Link to="/github/$owner/$repo/$kind/$number" params={route} className={row}
      title={[title, owners].filter(Boolean).join(" · ")}>{body}</Link> : <div className={row}>{body}</div>}
    {actions && route && p.state === "draft" && <MarkReadyButton pull={p} />}
    {actions && route && canMerge && <MergeButton pull={p} />}
  </div>;
}

function ThreadWork({ t, pulls, history }: { t: Thread; pulls: CardPull[]; history: boolean }) {
  const [open, setOpen] = useState(false);
  const merged = pulls.filter(p => p.state === "merged").length;
  const status = t.archived_at ? "Archivado" : t.state_stale ? "Sin conexión" : states[t.status] ?? t.status;
  return <div className="first:rounded-t-xl last:rounded-b-xl">
    <div className={`flex items-center gap-2 rounded-[inherit] px-3 ${hover}`}>
      <Link to="/threads/$threadId" params={{ threadId: t.id }} title={t.title}
        className="flex min-w-0 flex-1 items-center gap-2.5 py-3">
        <ModelLogo driver={t.provider} model={t.model} />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-medium">{t.title || "Abrir hilo"}</span>
          <span className={`mt-1 flex items-center gap-1.5 text-xs ${muted}`}>
            {t.archived_at ? <Icon icon={Archive} aria-hidden className="size-3.5" /> : <ThreadDot t={t} />}
            <span className="shrink-0">{status}</span>
            {t.branch && <Icon icon={GitBranch} aria-hidden className="ml-1 size-3.5 shrink-0" />}
            <span className="truncate">{t.branch || (t.model && `· ${t.model}`)}</span>
          </span>
        </span>
      </Link>
      {!!pulls.length && <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}
        title={`${merged} de ${pulls.length} PRs fusionadas`} aria-label={`${open ? "Ocultar" : "Ver"} PRs de ${t.title}`}
        className={`inline-flex shrink-0 items-center gap-1.5 rounded-md px-2 py-1.5 text-xs tabular-nums hover:bg-slate-100 dark:hover:bg-white/5 ${muted}`}>
        <Icon icon={GitPullRequest} className="size-4" />{merged}/{pulls.length}
        <Icon icon={CaretDown} className={`ml-1 size-3 transition-transform ${open ? "rotate-180" : ""}`} />
      </button>}
    </div>
    {open && <div className="ml-5 divide-y divide-slate-200 border-l border-slate-200 pl-1 dark:divide-border dark:border-border">
      {pulls.map(p => <PullRow key={key(p)} p={p} actions={!history && !t.archived_at} />)}
    </div>}
  </div>;
}

export function TaskWork({ c, tab }: { c: Card; tab: string }) {
  const [repo, setRepo] = useState("");
  const [state, setState] = useState("");
  const [thread, setThread] = useState("");
  const all = [...c.threads, ...(c.archived_threads ?? [])];
  const history = tab === "Historial";
  const pulls = history ? c.history ?? [] : c.pulls;
  if (tab === "PRs") {
    const filtered = pulls.filter(p => (!repo || repo === p.repo) && (!state || p.state === state) && (!thread || p.thread_ids?.includes(thread)));
    const filter = "min-w-0 [&>button]:text-xs";
    return <section className="space-y-3">
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
        <Select className={filter} ariaLabel="Repositorio" value={repo} onChange={setRepo}
          options={[{ value: "", label: "Repositorios" }, ...[...new Set(pulls.map(p => p.repo).filter(Boolean))].map(value => ({ value, label: value }))]} />
        <Select className={filter} ariaLabel="Estado" value={state} onChange={setState}
          options={[{ value: "", label: "Estados" }, ...Object.entries(labels).map(([value, label]) => ({ value, label }))]} />
        <Select className={`${filter} max-sm:col-span-2`} ariaLabel="Hilo" value={thread} onChange={setThread}
          options={[{ value: "", label: "Todos los hilos" }, ...all.map(t => ({ value: t.id, label: t.title || t.id }))]} />
      </div>
      {filtered.length ? <div className={group}>{filtered.map(p => <PullRow key={key(p)} p={p} actions threads={all} />)}</div>
        : <p className={`py-6 text-center text-sm ${muted}`}>Sin PRs para estos filtros.</p>}
    </section>;
  }
  const threads = history ? all.filter(t => t.archived_at || pulls.some(p => p.thread_ids?.includes(t.id))) : all;
  if (!threads.length) return <p className={`py-6 text-center text-sm ${muted}`}>{history ? "Sin ciclos anteriores." : "Aún no hay hilos."}</p>;
  return <section className={group}>
    {threads.map(t => {
      const list = [...pulls, ...(history && t.archived_at ? c.pulls : [])].filter(p => p.thread_ids?.includes(t.id));
      return <ThreadWork key={t.id} t={t} pulls={list} history={history} />;
    })}
  </section>;
}
