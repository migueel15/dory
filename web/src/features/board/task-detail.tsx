import { ArrowSquareOut,CaretDown,Chats,Check,ClipboardText,DotsThree,GitBranch,GitPullRequest,GithubLogo,LinkSimple,PencilSimple,Rocket,X } from "@phosphor-icons/react";
import { Icon } from "../../components/icon";
import { useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { createPortal } from "react-dom";
import { Suspense,lazy,useEffect,useLayoutEffect,useId,useRef,useState } from "react";
import { COLUMN_LABELS,repoName,type Column } from "../../api/client";
import type { Card } from "../../api/types.gen";
import { useBoard,useCard,usePlan,useProjects,useRepositories } from "../../api/queries/hooks";
import { qk } from "../../api/queries/keys";
import { useArchiveTask,useDependencies,usePlans,useTaskDependency,useTaskStage,useUpdateTask } from "../../api/queries/tasks";
import { ProjectIcon } from "../../components/project-icon";
import { askConfirm } from "../../components/confirm";
import { TaskWork } from "./task-work";
import { githubRoute } from "../../components/refs";
import { Md } from "../../components/markdown";
import { Button,ErrorText,Input,Label,Modal,Select,iconButton } from "../../components/ui";
import { DictationField } from "../composer/dictation-field";
import { LaunchModal, TaskLaunch } from "./task-launch";
import { useDictationInProgress } from "../composer/local-dictation";
import { slot } from "./card-status";
import { PILL,MarkReadyButton,TaskPills } from "./task-card";
import { type QuickLaunch } from "./task-quick-menu";

// The plan editor carries tiptap: it loads only when a plan is shown.
const PlanDoc = lazy(() => import("../../components/plan-doc").then((m) => ({ default: m.PlanDoc })));

export const COLUMN_TONE: Record<Column, string> = {
  inbox: "bg-slate-100 text-slate-700 dark:bg-raised dark:text-text-secondary",
  ready: "bg-indigo-100 text-indigo-800 dark:bg-indigo-950 dark:text-indigo-300",
  working: "bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300",
  needs_you: "bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-300",
  in_review: "bg-violet-100 text-violet-800 dark:bg-violet-950 dark:text-violet-300",
  ready_to_merge: "bg-sky-100 text-sky-800 dark:bg-sky-950 dark:text-sky-300",
  done: "bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300",
  cancelled: "bg-slate-100 text-slate-500 dark:bg-raised dark:text-muted",
};

// TaskDetail is the task card. The board shows it as a wide modal; a thread shows
// it as a narrow side card (layout "side") with the same content and actions.
// issueOf is the issue of a task: the item of a GitHub task, or the issue noted on an internal one.
const issueOf = (c: Card) => (c.source === "github" ? c.number : c.issue_number) ?? undefined;

export function TaskDetail({ id, launch: initialLaunch, onClose, layout = "modal" }: { id: string; launch?: QuickLaunch; onClose: () => void; layout?: "modal" | "side" }) {
  const side = layout === "side";
  const qc = useQueryClient();
  const dictating = useDictationInProgress();
  const card = useCard(id);
  const plans = usePlans(id);
  const planDoc = usePlan(id);
  const deps = useDependencies(id);
  const board = useBoard();
  const repos = useRepositories();
  const projects = useProjects();
  const [draft, setDraft] = useState<{ title: string; description: string; issue: string; pr: string; repo: string }>();
  const [tab,setTab] = useState("Descripción");
  const planSection = useRef<HTMLDetailsElement>(null);
  const menuId = useId();
  const menuTrigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const openPlan = () => {
    setTab("Plan");
    const details = planSection.current;
    if (!details) return;
    details.open = true;
    details.querySelector("summary")?.focus({ preventScroll: true });
    details.scrollIntoView({ block: "nearest" });
  };
  const [editing, setEditing] = useState(false);
  const anchor = useRef<HTMLElement | null>(null);
  const [selected, setMode] = useState<QuickLaunch>();
  const mode = initialLaunch ?? selected;
  const closeLaunch = () => { setMode(undefined); anchor.current?.focus({ preventScroll: true }); };
  const c = card.data;
  useEffect(() => { if (c && !draft) setDraft({ title: c.title, description: c.description, issue: issueOf(c)?.toString() ?? "", pr: c.pr_number?.toString() ?? "", repo: c.repository_id ?? "" }); }, [c]); // eslint-disable-line react-hooks/exhaustive-deps
  const refresh = () => { qc.invalidateQueries({ queryKey: qk.card(id) }); qc.invalidateQueries({ queryKey: qk.board() }); };
  const save = useUpdateTask(id, () => ({ title: draft!.title, description: draft!.description, issue_number: draft!.issue ? Number(draft!.issue) : null, pr_number: draft!.pr ? Number(draft!.pr) : null, repository_id: draft!.repo || null }), {
    onSuccess: () => { refresh(); setEditing(false); },
  });
  const stage = useTaskStage(id, { onSuccess: refresh });
  // The repository follows the project: its only one, or none.
  const move = useUpdateTask(id, (project: string) => {
    const own = (repos.data ?? []).filter((r) => r.project_id === project);
    return { project_id: project || null, repository_id: own.length === 1 ? own[0].id : null };
  }, {
    onSuccess: (t) => { setDraft((d) => d && { ...d, repo: t.repository_id ?? "" }); refresh(); },
  });
  const dep = useTaskDependency(id, {
    onSuccess: () => { qc.invalidateQueries({ queryKey: qk.dependencies(id) }); refresh(); },
  });
  const archive = useArchiveTask(id, { onSuccess: () => { refresh(); onClose(); } });
  // frame is the modal on the board and a plain card in a thread.
  const frame = (title: string, children: React.ReactNode) => side ? (
    <div role="region" aria-label={title} className="space-y-4">
      <div className="flex items-start justify-between gap-2">
        <h2 className="min-w-0 wrap-break-word text-lg font-semibold leading-tight">{title}</h2>
      </div>
      {children}
    </div>
  ) : <Modal title={title} onClose={mode ? closeLaunch : onClose} className="!max-w-5xl sm:!p-6 [&>div:first-child>h2]:text-2xl [&>div:first-child>h2]:leading-tight">{children}</Modal>;
  const launchLabel = mode === "implement" ? "Implementar" : "Definir plan";
  if (initialLaunch && !c) return <LaunchModal title={launchLabel} onClose={onClose}><ErrorText error={card.error} /></LaunchModal>;
  if (!c || !draft) return initialLaunch ? null : frame("Tarea", <ErrorText error={card.error} />);
  const dirty = draft.title !== c.title || draft.description !== c.description || draft.issue !== (issueOf(c)?.toString() ?? "") || draft.pr !== (c.pr_number?.toString() ?? "") || draft.repo !== (c.repository_id ?? "");
  const others = (board.data?.cards ?? []).filter((o) => o.id !== id && (!c.project_id || o.project_id === c.project_id));
  const latest = [...(plans.data ?? [])].sort((a, b) => b.version - a.version)[0];
  // The latest plan has to be accepted before the task is implemented.
  const planPending = !!latest && !latest.accepted_at;
  const planAccepted = !!planDoc.data?.accepted_at;
  const hasPlanContent = !!planDoc.data?.body_md.trim();
  const reviewPlan = hasPlanContent && !planAccepted;
  const launchBlocked = c.blockers.length > 0 || planPending || reviewPlan;
  const selector = mode && <>
    {mode === "implement" && !hasPlanContent && !planAccepted && <p className="text-xs text-slate-600 dark:text-muted">Se implementará sin plan, a partir de la descripción.</p>}
    {planDoc.data ? <TaskLaunch task={c} action={mode} onClose={initialLaunch ? onClose : closeLaunch}
      blocked={mode === "implement" && launchBlocked ? (c.blockers.length ? "Resuelve las dependencias para implementar." : "Acepta el plan para implementar.") : undefined} />
      : <ErrorText error={planDoc.error} />}
  </>;
  if (initialLaunch) return <LaunchModal title={`${launchLabel} · ${c.title}`} onClose={onClose}>
    {selector}
  </LaunchModal>;
  const projectRepos = (repos.data ?? []).filter((r) => !c.project_id || r.project_id === c.project_id);
  const githubRepo = c.repo && /^[\w.-]+\/[\w.-]+$/.test(c.repo) ? `https://github.com/${c.repo}` : undefined;
  const pullNumber = c.pull?.number ?? c.pr_number ?? (c.pulls.length === 1 ? c.pulls[0].number : undefined);
  const pullRoute = githubRoute(c.pull?.url) ?? (c.pulls.length===1 ? githubRoute(`https://github.com/${c.pulls[0].repo}/pull/${c.pulls[0].number}`) : undefined) ?? githubRoute(githubRepo && pullNumber ? `${githubRepo}/pull/${pullNumber}` : undefined);
  const openLaunch = (next: QuickLaunch, trigger = menuTrigger.current) => { anchor.current = trigger; menu.current?.hidePopover(); setMode(next); };
  const openMenu = () => {
    const trigger = menuTrigger.current, popover = menu.current;
    if (!trigger || !popover) return;
    const { right, bottom } = trigger.getBoundingClientRect();
    popover.style.top = `${bottom + 6}px`;
    popover.style.left = `${Math.max(12, right - 224)}px`;
  };
  const working = c.threads.find((t) => t.status === "working");
  const waiting = c.threads.find((t) => t.status === "waiting" || (t.pending_questions ?? 0) > 0);
  const failed = c.threads.find((t) => t.status === "error");
  const merged = c.column === "done" && c.pulls.some(p => p.state === "merged");
  const blockerTitles = c.blockers.map((b) => others.find((o) => o.id === b)?.title ?? b);
  // next is the single step the task needs now: what happens, why and the one action that moves it on.
  type Next = { tone: string; title: string; detail?: React.ReactNode; action?: React.ReactNode };
  const tones = {
    info: "border-blue-200 bg-blue-50 dark:border-blue-900 dark:bg-blue-950/40",
    warn: "border-amber-200 bg-amber-50 dark:border-amber-900 dark:bg-amber-950/40",
    ok: "border-emerald-200 bg-emerald-50 dark:border-emerald-900 dark:bg-emerald-950/40",
    bad: "border-red-200 bg-red-50 dark:border-red-900 dark:bg-red-950/40",
    idle: "border-slate-200 bg-slate-50 dark:border-border dark:bg-raised/40",
  };
  const threadLink = (t: { id: string }, label: string) => (
    <Link to="/threads/$threadId" params={{ threadId: t.id }} className="inline-flex items-center gap-1.5 rounded-md bg-slate-900 px-3 py-1.5 text-sm font-medium text-white hover:bg-slate-700 dark:bg-accent dark:hover:bg-accent-hover"><Icon icon={Chats} className="size-4" />{label}</Link>
  );
  const launchButton = (label: string, next: "define" | "implement", disabled = false, variant: "default" | "ghost" = "default") => (
    <Button data-launch={next} variant={variant} aria-haspopup="dialog" onClick={e => openLaunch(next, e.currentTarget)} disabled={disabled || !planDoc.data}>{next === "define" ? <Icon icon={ClipboardText} className="size-4" /> : <Icon icon={Rocket} className="size-4" />}{label}</Button>
  );
  const prLink = pullRoute && <Link to="/github/$owner/$repo/$kind/$number" params={pullRoute} className="inline-flex items-center gap-1.5 rounded-md bg-slate-900 px-3 py-1.5 text-sm font-medium text-white hover:bg-slate-700 dark:bg-accent dark:hover:bg-accent-hover"><Icon icon={GitPullRequest} className="size-4" />Abrir PR</Link>;
  const hasActivePull = (c.pulls ?? []).some((p) => p.state !== "merged" && p.state !== "closed") || (!!pullNumber && c.pr_state !== "merged" && c.pr_state !== "closed");
  // The pull request decides the column; stage only counts without one.
  const doneByHand = c.column === "done" && c.stage === "done" && !pullNumber && !c.pulls.length;
  // An external task is closed by its provider; reopening it reopens the item.
  const closedExternal = c.source !== "internal" && (c.column === "done" || c.column === "cancelled");
  const next: Next =
    c.column === "cancelled" ? { tone: tones.idle, title: "Tarea cancelada", detail: "No se trabajará en ella salvo que la reabras.", action: <Button variant="ghost" onClick={() => stage.mutate("ready")}>Reabrir</Button> }
    : waiting ? { tone: tones.warn, title: "Un agente necesita tu respuesta", detail: waiting.title, action: threadLink(waiting, "Responder") }
    : failed ? { tone: tones.bad, title: "El hilo falló", detail: failed.title, action: threadLink(failed, "Ver hilo") }
    : c.pulls.length > 1 ? {tone: c.column === "needs_you" ? tones.warn : tones.info, title: COLUMN_LABELS[c.column], detail: `${c.pulls.filter(p=>p.state==="merged").length} de ${c.pulls.length} PRs fusionadas`, action:<Button variant="ghost" onClick={()=>setTab("PRs")}>Ver PRs</Button>}
    : c.column === "done" && !c.pulls.length && !!c.history?.length ? {tone:tones.ok,title:"Completada",detail:"Las entregas anteriores están en el historial.",action:<Button variant="ghost" onClick={()=>setTab("Historial")}>Ver historial</Button>}
    : doneByHand ? { tone: tones.ok, title: "Completada", detail: "Marcada como hecha sin pull request.", action: <Button variant="ghost" onClick={() => stage.mutate("ready")}>Reabrir</Button> }
    : merged ? { tone: tones.ok, title: "Completada", detail: `La PR #${pullNumber} está fusionada.`, action: prLink }
    : working ? { tone: tones.info, title: working.kind === "plan" ? "Un agente está planificando" : "Un agente está trabajando", detail: working.title, action: threadLink(working, "Ver hilo") }
    : c.column === "needs_you" && c.reason === "ready_to_validate" ? { tone: tones.info, title: "Lista para validar", detail: c.pull?.draft ? `La implementación terminó con la PR #${pullNumber} en borrador. Revísala y márcala como ready cuando estés conforme.` : "La implementación terminó. Revísala y márcala como hecha o abre una PR.", action: <div className="flex flex-wrap items-center gap-2">{c.pull?.draft && <MarkReadyButton pull={c.pull} />}{prLink ?? (!hasActivePull && <Button onClick={() => stage.mutate("done")}>Marcar como hecha</Button>)}</div> }
    : c.column === "needs_you" && c.reason === "pr_closed_unmerged" ? { tone: tones.warn, title: "Pull request cerrada sin fusionar", detail: "Decide si abrir otra PR, volver a inbox o cancelar la tarea.", action: prLink }
    : !c.pull && c.pulls.length ? {tone:tones.info,title:COLUMN_LABELS[c.column],detail:`PR #${pullNumber}`,action:prLink}
    : c.pull ? { tone: c.pull.ci === "FAILURE" || c.pull.ci === "ERROR" || c.pull.mergeable === "CONFLICTING" ? tones.bad : c.pull.draft ? tones.info : tones.ok, title: `PR #${pullNumber}: ${slot(c).label}`, detail: c.pull.draft ? "La PR sigue en borrador hasta que la marques como lista." : undefined, action: prLink }
    : reviewPlan ? { tone: tones.warn, title: `Revisa y acepta el plan${planDoc.data?.revision ? ` V${planDoc.data.revision}` : ""}`, detail: "Hasta aceptarlo no se puede implementar.", action: <Button onClick={openPlan}><Icon icon={ClipboardText} className="size-4" />Revisar plan</Button> }
    : !planAccepted ? { tone: tones.idle, title: "Define el plan o implementa directamente", detail: c.blockers.length ? `El plan es opcional. Para implementar, termina antes: ${blockerTitles.join(", ")}.` : c.description.trim() ? "Se recomienda un plan para tareas complejas; si es sencilla, mándala a implementar." : "Añade una descripción para que el agente sepa qué hacer.", action: <div className="flex flex-wrap gap-2">{launchButton("Implementar directamente", "implement", c.blockers.length > 0, "ghost")}{launchButton("Definir plan", "define")}</div> }
    : c.blockers.length ? { tone: tones.warn, title: `Bloqueada por ${c.blockers.length === 1 ? "una dependencia" : `${c.blockers.length} dependencias`}`, detail: `Termina antes: ${blockerTitles.join(", ")}.`, action: launchButton("Implementar", "implement", true) }
    : { tone: tones.ok, title: "Lista para implementar", detail: "El plan está aceptado y no hay bloqueos.", action: launchButton("Implementar", "implement") };
  // steps shows where the task is in its path: description, plan, implementation and pull request.
  const steps: { label: string; state: "done" | "now" | "todo" }[] = [
    { label: "Descripción", state: c.description.trim() ? "done" : "now" },
    { label: hasPlanContent || planAccepted ? "Plan" : "Plan (opcional)", state: planAccepted || c.pulls.length || working ? "done" : hasPlanContent ? "now" : c.description.trim() ? "now" : "todo" },
    { label: "Implementación", state: c.pulls.length ? "done" : planAccepted || working ? "now" : "todo" },
    { label: "PR", state: merged ? "done" : c.pulls.length ? "now" : "todo" },
  ];
  const heading = "mb-2 flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-muted";
  const total = c.threads.length + (c.archived_threads?.length ?? 0);
  const menuItem = "flex w-full items-center gap-2 rounded-md px-3 py-2 text-left text-sm hover:bg-slate-100 disabled:opacity-50 dark:hover:bg-raised";
  return (
    frame(c.title, <>
      {/* One line: where the task belongs, its column and what is linked to it. */}
      <div className="flex items-start gap-2">
        <div className="flex min-h-8 min-w-0 flex-1 flex-wrap items-center gap-2 text-xs">
          <Select plain className="min-w-0 max-w-64 [&>button]:max-w-full [&>button]:font-semibold" value={c.project_id ?? ""} disabled={move.isPending || !projects.data || !repos.data}
            onChange={(v) => v !== (c.project_id ?? "") && move.mutate(v)}
            options={[{ value: "", label: "Sin proyecto", icon: <ProjectIcon className="size-5 text-slate-500 dark:text-muted" /> }, ...(projects.data ?? []).map((p) => ({ value: p.id, label: p.name, icon: <ProjectIcon project={p} className="size-5" /> }))]} />
          <span className={`inline-flex shrink-0 rounded-full px-2.5 py-0.5 text-xs font-medium ${COLUMN_TONE[c.column]}`}>{COLUMN_LABELS[c.column]}</span>
          <TaskPills c={c} />
          {c.repo && (githubRepo ? <a className={`${PILL} max-w-full !shrink hover:bg-slate-100 dark:hover:bg-white/5`} href={githubRepo} target="_blank" rel="noreferrer" title="Abrir en GitHub"><Icon icon={GithubLogo} className="size-3.5 shrink-0" /><span className="truncate">{c.repo}</span><Icon icon={ArrowSquareOut} className="size-3 shrink-0 opacity-60" /></a> : <span className={PILL}>{c.repo}</span>)}
          {c.branch && <span className={`${PILL} max-w-full !shrink font-mono`} title={c.branch}><Icon icon={GitBranch} className="size-3.5 shrink-0" /><span className="truncate">{c.branch}</span></span>}
        </div>
        <button ref={menuTrigger} type="button" popoverTarget={menuId} onClick={openMenu} aria-label="Más acciones" className={`${iconButton} ml-auto`}><Icon icon={DotsThree} className="size-5" /></button>
        <div ref={menu} id={menuId} popover="auto" role="menu" className="fixed m-0 w-56 rounded-xl border border-slate-200 bg-white p-1 text-slate-900 shadow-xl dark:border-border dark:bg-surface dark:text-white">
          <button type="button" role="menuitem" className={menuItem} onClick={() => { setEditing(true); menu.current?.hidePopover(); }}><Icon icon={PencilSimple} className="size-4" />Editar tarea</button>
          <button type="button" role="menuitem" className={menuItem} disabled={!planDoc.data} onClick={() => openLaunch(planAccepted || !hasPlanContent ? "implement" : "define")}><Icon icon={Rocket} className="size-4" />Abrir otro hilo</button>
          {c.stage !== "ready" && c.column === "inbox" && <button type="button" role="menuitem" className={menuItem} onClick={() => stage.mutate("ready")}>Marcar como lista</button>}
          {c.stage === "ready" && c.column === "ready" && <button type="button" role="menuitem" className={menuItem} onClick={() => stage.mutate("inbox")}>Volver a Entrada</button>}
          {!hasActivePull && c.column !== "done" && c.column !== "cancelled" && <button type="button" role="menuitem" className={menuItem} onClick={() => stage.mutate("done")}>Marcar como hecha</button>}
          {c.stage === "cancelled" || doneByHand || closedExternal ? <button type="button" role="menuitem" className={menuItem} onClick={() => stage.mutate("ready")}>Reabrir</button> : <button type="button" role="menuitem" className={menuItem} onClick={() => stage.mutate("cancelled")}>Cancelar tarea</button>}
          <div className="my-1 border-t border-slate-200 dark:border-border" />
          <button type="button" role="menuitem" className={`${menuItem} text-red-700 dark:text-red-400`} onClick={() => { menu.current?.hidePopover(); askConfirm("¿Archivar la tarea?", "Archivar").then((ok) => ok && archive.mutate()); }}>Archivar</button>
        </div>
      </div>

      {side ? (() => {
        const at = Math.max(0, steps.findIndex((s) => s.state !== "done"));
        const current = steps.every((s) => s.state === "done") ? steps.length - 1 : at;
        return (
          <div aria-label="Progreso de la tarea" className="space-y-1.5">
            <ol className="grid grid-cols-4 gap-1">
              {steps.map((s) => (
                <li key={s.label} title={s.label} aria-label={`${s.label}: ${s.state === "done" ? "hecho" : s.state === "now" ? "en curso" : "pendiente"}`}
                  className={`h-1.5 rounded-full ${s.state === "done" ? "bg-emerald-600" : s.state === "now" ? "bg-slate-900 dark:bg-white" : "bg-slate-200 dark:bg-border-strong"}`} />
              ))}
            </ol>
            <p className="text-xs text-slate-500 dark:text-muted">Paso {current + 1} de {steps.length} · <span className="font-medium text-slate-900 dark:text-white">{steps[current].label}</span></p>
          </div>
        );
      })() : (
      <ol aria-label="Progreso de la tarea" className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
        {steps.map((s, i) => (
          <li key={s.label} className="flex items-center gap-2">
            {i > 0 && <span aria-hidden="true" className="h-px w-4 bg-slate-300 dark:bg-border-strong sm:w-8" />}
            <span aria-current={s.state === "now" ? "step" : undefined} className={`inline-flex items-center gap-1.5 font-medium ${s.state === "done" ? "text-emerald-700 dark:text-emerald-400" : s.state === "now" ? "text-slate-900 dark:text-white" : "text-slate-400 dark:text-muted"}`}>
              <span className={`grid size-5 place-items-center rounded-full border text-[10px] ${s.state === "done" ? "border-emerald-600 bg-emerald-600 text-white" : s.state === "now" ? "border-slate-900 dark:border-white" : "border-slate-300 dark:border-border-strong"}`}>
                {s.state === "done" ? <Icon icon={Check} className="size-3" /> : i + 1}
              </span>
              {s.label}
            </span>
          </li>
        ))}
      </ol>
      )}

      <section aria-label="Siguiente paso" className={`flex flex-wrap items-center gap-3 rounded-xl border p-4 ${next.tone}`}>
        <div className="min-w-0 flex-1">
          <p className="text-sm font-semibold">{next.title}</p>
          {next.detail && <p className="mt-0.5 text-sm text-slate-600 dark:text-muted">{next.detail}</p>}
        </div>
        {next.action}
        <ErrorText error={stage.error ?? archive.error ?? move.error} />
      </section>

      <div className={`grid items-start gap-6 ${side ? "" : "md:grid-cols-[minmax(0,1fr)_minmax(0,16rem)]"}`}>
        <div className="min-w-0 space-y-4">
          <nav aria-label="Detalle de tarea" className="flex flex-wrap items-center gap-x-4 border-b border-slate-200 text-sm dark:border-border">
            {["Descripción","Plan","Hilos","PRs","Historial"].map(name=><button type="button" key={name} aria-pressed={tab===name}
              className="border-b-2 border-transparent py-2 text-slate-500 hover:text-slate-900 aria-pressed:border-current aria-pressed:font-medium aria-pressed:text-slate-900 dark:text-muted dark:hover:text-white dark:aria-pressed:text-white"
              onClick={()=>setTab(name)}>{name}{name==="Hilos" ? " · "+total : name==="PRs" ? " · "+c.pulls.length : ""}</button>)}
          </nav>
          {tab==="Hilos" && launchButton("Abrir otro hilo","implement",launchBlocked,"ghost")}
          {["Hilos","PRs","Historial"].includes(tab) && <TaskWork c={c} tab={tab} />}
          <section hidden={tab!=="Descripción"}>
            <div className="flex items-center">
              <h3 className={heading}>{editing ? "Editar tarea" : "Descripción"}</h3>
              {!editing && <button type="button" onClick={() => setEditing(true)} className="mb-2 ml-auto inline-flex items-center gap-1 text-xs font-medium text-slate-500 hover:text-slate-900 dark:text-muted dark:hover:text-white"><Icon icon={PencilSimple} className="size-3.5" />Editar</button>}
            </div>
            {editing ? (
              <div className="space-y-3 rounded-xl border border-slate-200 p-4 dark:border-border">
                <Label text="Título"><Input autoFocus value={draft.title} onChange={(e) => setDraft({ ...draft, title: e.target.value })} className="!text-base font-semibold" aria-label="Título" /></Label>
                <DictationField label="Descripción" rows={6} value={draft.description} onValue={(description) => setDraft((current) => current && { ...current, description })} aria-label="Descripción" placeholder="Qué cambiar y cómo comprobarlo" />
                <div className="grid gap-2 sm:grid-cols-3">
                  <Label text="Repositorio"><Select value={draft.repo} onChange={(v) => setDraft({ ...draft, repo: v })} options={[{ value: "", label: projectRepos.length === 1 ? "El del proyecto" : "—" }, ...projectRepos.map((r) => ({ value: r.id, label: repoName(r.remote_url) }))]} /></Label>
                  <Label text="Issue"><Input inputMode="numeric" value={draft.issue} onChange={(e) => setDraft({ ...draft, issue: e.target.value.replace(/\D/g, "") })} /></Label>
                  <Label text="Pull request"><Input inputMode="numeric" value={draft.pr} onChange={(e) => setDraft({ ...draft, pr: e.target.value.replace(/\D/g, "") })} placeholder="Se detecta por la rama" /></Label>
                </div>
                <div className="flex gap-2">
                  <Button onClick={() => save.mutate()} disabled={!dirty || dictating || save.isPending}>Guardar cambios</Button>
                  <Button variant="ghost" onClick={() => { setDraft({ title: c.title, description: c.description, issue: issueOf(c)?.toString() ?? "", pr: c.pr_number?.toString() ?? "", repo: c.repository_id ?? "" }); setEditing(false); }}>Descartar</Button>
                </div>
                <ErrorText error={save.error} />
              </div>
            ) : c.description.trim() ? <Md>{c.description}</Md> : (
              <button type="button" onClick={() => setEditing(true)} className="w-full rounded-xl border border-dashed border-slate-300 p-4 text-left text-sm text-slate-500 hover:bg-slate-50 dark:border-border-strong dark:text-muted dark:hover:bg-raised">Sin descripción. Añade qué cambiar y cómo comprobarlo.</button>
            )}
          </section>

          <details ref={planSection} open={tab==="Plan"} hidden={tab!=="Plan"} className="group overflow-hidden rounded-xl border border-slate-200 dark:border-border">
            <summary className="flex cursor-pointer list-none flex-wrap items-center gap-2 px-4 py-3 text-sm font-semibold hover:bg-slate-50 dark:hover:bg-raised">
              <span className="inline-flex items-center gap-2">
                <Icon icon={ClipboardText} className="size-4" />Plan
                {!!planDoc.data?.revision && <span className="text-xs font-medium tabular-nums text-slate-600 dark:text-muted">V{planDoc.data.revision}</span>}
              </span>
              <span className="ml-auto flex flex-wrap items-center gap-2 text-xs font-medium text-slate-600 dark:text-muted">
                {planAccepted ? (
                  <span className="inline-flex items-center gap-1 text-emerald-700 dark:text-emerald-400"><Icon icon={Check} aria-hidden="true" className="size-3.5 shrink-0" />Aceptado</span>
                ) : hasPlanContent ? (
                  <span className="text-amber-700 dark:text-amber-400">Pendiente de aceptar</span>
                ) : planDoc.data ? "Sin plan" : planDoc.isError ? "Estado no disponible" : "Cargando…"}
                <Icon icon={CaretDown} className="size-4 transition-transform group-open:rotate-180" />
              </span>
            </summary>
            <Suspense fallback={null}><PlanDoc taskId={id} showStatus={false} reader onAccepted={() => { if (planSection.current) planSection.current.open = false; }} /></Suspense>
          </details>
        </div>

        <aside className={`min-w-0 space-y-6 ${side ? "" : "md:border-l md:border-slate-200 md:pl-6 md:dark:border-border"}`}>
          <section>
            <h3 className={heading}><Icon icon={LinkSimple} className="size-4" />Dependencias</h3>
            {!deps.data?.length && <p className="px-2 text-sm text-slate-500 dark:text-muted">No depende de otras tareas.</p>}
            {(deps.data ?? []).map((d) => {
              const o = others.find((x) => x.id === d.depends_on_id);
              const open = c.blockers.includes(d.depends_on_id);
              return (
                <div key={d.depends_on_id} className="flex items-center gap-2 px-2 py-1 text-sm">
                  <span aria-label={open ? "Pendiente" : "Terminada"} className={`size-2 shrink-0 rounded-full ${open ? "bg-amber-500" : "bg-emerald-500"}`} />
                  <Link to="/tasks" search={{ task: d.depends_on_id } as never}
                    className={`min-w-0 flex-1 wrap-break-word hover:underline ${open ? "" : "text-slate-500 line-through dark:text-muted"}`}>
                    {o?.title ?? d.depends_on_id}
                  </Link>
                  <button type="button" className={iconButton} aria-label="Quitar dependencia" onClick={() => dep.mutate({ other: d.depends_on_id, add: false })}><Icon icon={X} className="size-4" /></button>
                </div>
              );
            })}
            <Select plain className="mt-2" value="" disabled={dep.isPending || !deps.data || !board.data} onChange={(v) => v && dep.mutate({ other: v, add: true })} placeholder="Añadir dependencia…"
              options={others.filter((o) => !deps.data?.some((d) => d.depends_on_id === o.id)).map((o) => ({ value: o.id, label: o.title }))} />
            <ErrorText error={dep.error ?? deps.error ?? board.error} />
          </section>

        </aside>
      </div>
      {mode && <LaunchPopover title={launchLabel} onClose={closeLaunch} trigger={() => anchor.current}>
        {selector}
      </LaunchPopover>}
    </>)
  );
}

function LaunchPopover({ title, trigger, onClose, children }: {
  title: string; trigger: () => HTMLElement | null; onClose: () => void; children: React.ReactNode;
}) {
  const panel = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = panel.current;
    const button = trigger();
    if (!el || !button) return;
    const place = () => {
      const rect = button.getBoundingClientRect();
      const { offsetWidth: width, offsetHeight: height } = el;
      const below = rect.bottom + 8;
      const above = rect.top - height - 8;
      const top = below + height > window.innerHeight - 12 && above >= 12 ? above : below;
      el.style.left = `${Math.max(12, Math.min(rect.right - width, window.innerWidth - width - 12))}px`;
      el.style.top = `${Math.max(12, Math.min(top, window.innerHeight - height - 12))}px`;
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(el);
    observer.observe(button);
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [trigger]);
  return createPortal(
    <div data-task-launch className="fixed inset-0 z-[60] [@media(max-height:540px)]:overflow-auto" onClick={e => {
      e.stopPropagation();
      if (e.target === e.currentTarget) onClose();
    }} onKeyDown={e => { if (e.key === "Escape") onClose(); }}>
      <div ref={panel} role="dialog" aria-label={title} className="absolute w-[min(32rem,calc(100vw-1.5rem))] space-y-3 rounded-xl border border-slate-200 bg-white p-4 shadow-xl dark:border-border dark:bg-surface">
        <div className="flex items-center justify-between">
          <h3 className="font-semibold">{title}</h3>
          <button autoFocus type="button" className={iconButton} aria-label="Cerrar configuración" onClick={onClose}><Icon icon={X} className="size-4" /></button>
        </div>
        {children}
      </div>
    </div>, document.body);
}
