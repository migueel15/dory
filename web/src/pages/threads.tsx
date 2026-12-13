import { groupThreads,type ThreadGroup } from "../features/thread/thread-groups";
import { ChildStatus,ThreadTree } from "../features/thread/thread-tree";
import { ProjectIcon } from "../components/project-icon";
import { Archive,ArrowBendUpLeft,CaretRight,ChatCircle,FolderSimplePlus,MagnifyingGlass,Plus,PushPin,SidebarSimple,Stack,X } from "@phosphor-icons/react";
import { Link,Outlet,useNavigate,useParams } from "@tanstack/react-router";
import { useVirtualizer } from "@tanstack/react-virtual";
import { useEffect,useLayoutEffect,useMemo,useRef,useState,type CSSProperties,type ReactNode,type RefObject,type PointerEvent as ReactPointerEvent } from "react";
import { repoName,type Project,type Thread } from "../api/client";
import { useMesh,useNode,useProjects,useRepositories } from "../api/queries/hooks";
import { needsAttention,snoozed,useThreadList } from "../api/queries/threads";
import { EnvIcon } from "../components/env-icon";
import { useCommand } from "../components/shortcuts";
import { ErrorText } from "../components/ui";
import { ProviderIcon } from "../features/composer/launch-picker";
import { KeptWorktrees } from "../features/settings/kept-worktrees";
import { useThreadMenu } from "../features/thread/thread-menu";
import { RefChip,useThreadRefs,type GhRef } from "../features/thread/thread-refs";
import { storage,storageKeys } from "../lib/storage";
import { useSwipeDrawer } from "../lib/swipe";
import { events,useEmitter } from "../lib/store";
import { clearNewThreadDraft,clearThreadDraft,useNewThreadDraft,useThreadDrafts,type NewThreadDraft } from "../lib/thread-drafts";
import { ThreadsFold } from "../lib/threads-fold";
import { useProject } from "../project";
import { threadMode } from "../thread-mode";
import { NewThread } from "./home";
import { NewProject } from "./projects";

const LIST_W = 336;
const clampList = (w: number) => Math.round(Math.min(Math.max(w, 240), 560));

// Threads keeps the list of threads on the left and the open one on the right.
export function Threads() {
  const { threadId, id: externalId } = useParams({ strict: false }) as { threadId?: string; id?: string };
  const isNewThreadRoute = !threadId && !externalId;
  const project = useProject();
  const [query, setQuery] = useState("");
  const [needsYouOpen, setNeedsYouOpen] = useState(true);
  const [workingOpen, setWorkingOpen] = useState(true);
  const [regularOpen, setRegularOpen] = useState(true);
  const [archivedOpen, setArchivedOpen] = useState(false);
  const listScroller = useRef<HTMLDivElement>(null);
  const [addingProject, setAddingProject] = useState(false);
  // On desktop the thread list folds away while a thread is open; remembered in this browser.
  const [listFolded, setListFolded] = useState(() => { try { return storage.get(storageKeys.threadsFolded) === "1"; } catch { return false; } });
  const foldList = (v: boolean) => { setListFolded(v); try { storage.set(storageKeys.threadsFolded, v ? "1" : "0"); } catch { /* per-browser only */ } };
  // On mobile the thread list is a full-screen drawer closed by default,
  // opened via the top-left button or by swiping right (and closed by swiping left).
  const [mobileOpen, setMobileOpen] = useState(false);
  // Swipes are ignored inside tables, code blocks and other sideways scrollers.
  const { progress: swipeProgress, handlers: swipe } = useSwipeDrawer({ side: "left", open: mobileOpen, setOpen: setMobileOpen });
  useEffect(() => { setMobileOpen(false); }, [threadId]);
  const searchInput = useRef<HTMLInputElement>(null);
  useEmitter(events.focusThreadSearch, () => { foldList(false); setMobileOpen(true); requestAnimationFrame(() => searchInput.current?.focus()); });
  useEmitter(events.toggleThreadList, () => { foldList(!listFolded); setMobileOpen((v) => !v); });
  const folded = listFolded;
  useCommand("thread-list", () => { foldList(!listFolded); setMobileOpen((v) => !v); });
  // The list width is dragged from its right edge and kept per browser.
  const [listWidth, setListWidth] = useState(() => { try { return clampList(Number(storage.get(storageKeys.threadsWidth)) || LIST_W); } catch { return LIST_W; } });
  const [dragging, setDragging] = useState(false);
  const saveWidth = (w: number) => { setListWidth(w); try { storage.set(storageKeys.threadsWidth, String(w)); } catch { /* per-browser only */ } };
  const startDrag = (e: ReactPointerEvent) => {
    e.preventDefault();
    const x0 = e.clientX, w0 = listWidth;
    let w = w0;
    setDragging(true);
    const move = (ev: PointerEvent) => { w = clampList(w0 + ev.clientX - x0); setListWidth(w); };
    const up = () => { window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", up); document.body.style.cursor = ""; setDragging(false); saveWidth(w); };
    document.body.style.cursor = "col-resize";
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };
  const threads = useThreadList("active", { refetchInterval: 60_000 });
  const archivedThreads = useThreadList("archived", { refetchInterval: 60_000 });
  const nodes = useNode({ staleTime: 60_000 });
  const local = nodes.data?.node.id;
  const mesh = useMesh({ staleTime: 30_000 });
  // The environment a thread runs in, to show its icon in the list.
  const envOf = (id: string) => {
    if (id === local && nodes.data) return { name: nodes.data.node.name, icon: nodes.data.node.icon, os: nodes.data.node.os };
    const p = mesh.data?.peers.find((x) => x.id === id);
    return p ? { name: p.name, icon: p.info.node?.icon, os: p.info.node?.os } : { name: "Otro nodo" };
  };
  // Pull requests and issues of each thread, through its task.
  const refsOf = useThreadRefs();
  const drafts = useThreadDrafts();
  const newThreadDraft = useNewThreadDraft();
  const showNewThreadDraft = !!newThreadDraft && !isNewThreadRoute;
  // Each thread shows the name of its project; the search also finds it by repository.
  const projects = useProjects({ staleTime: 60_000 });
  // One lookup per project instead of a scan per thread and keystroke.
  const projectsByID = useMemo(() => new Map((projects.data ?? []).map((p) => [p.id, p])), [projects.data]);
  const projectOf = (id: string | null) => (id ? projectsByID.get(id) : undefined);
  const repos = useRepositories({ staleTime: 60_000 });
  // The repository labels of each project, joined once instead of filtered per row.
  const repoNamesByProject = useMemo(() => {
    const byProject = new Map<string, string>();
    for (const r of repos.data ?? []) {
      if (!r.project_id || r.archived_at) continue;
      const label = repoName(r.remote_url);
      const current = byProject.get(r.project_id);
      byProject.set(r.project_id, current ? `${current}, ${label}` : label);
    }
    return byProject;
  }, [repos.data]);
  const repoOf = (projectID: string | null) => (projectID ? repoNamesByProject.get(projectID) ?? "" : "");
  const sections = useMemo(() => {
    const q = query.trim().toLowerCase();
    const matchesQuery = (t: Thread) =>
      !q || t.title.toLowerCase().includes(q) || projectOf(t.project_id)?.name.toLowerCase().includes(q) || repoOf(t.project_id).toLowerCase().includes(q);
    const byRecency = (a: Thread, b: Thread) =>
      (b.pinned_at ? 1 : 0) - (a.pinned_at ? 1 : 0) || (b.last_activity_at ?? b.created_at).localeCompare(a.last_activity_at ?? a.created_at);

    const lookup = new Map<string, Thread>();
    for (const t of archivedThreads.data ?? []) lookup.set(t.id, t);
    for (const t of threads.data ?? []) lookup.set(t.id, t);
    const matches = (t: Thread) => {
      if (project && t.project_id !== project) return false;
      const parent = t.parent_id && lookup.get(t.parent_id);
      return matchesQuery(t) || !!(parent && matchesQuery(parent));
    };
    const active = (threads.data ?? []).filter(t => matches(t) && !t.archived_at && !t.settled_at && !snoozed(t));

    const draftRows: Thread[] = [];
    const needsYou: Thread[] = [];
    const working: Thread[] = [];
    const regular: Thread[] = [];

    for (const t of active) {
      if (needsAttention(t)) {
        needsYou.push(t);
      } else if (t.status === "working") {
        working.push(t);
      } else if (t.id !== threadId && drafts.has(t.id)) {
        draftRows.push(t);
      } else {
        regular.push(t);
      }
    }

    draftRows.sort((a, b) => (drafts.get(b.id) ?? 0) - (drafts.get(a.id) ?? 0) || byRecency(a, b));
    needsYou.sort(byRecency);
    working.sort(byRecency);
    regular.sort(byRecency);

    const archived = (archivedThreads.data ?? [])
      .filter((t) => !!t.archived_at && matches(t))
      .sort(byRecency);

    return {
      draftRows: groupThreads(draftRows, lookup), needsYou: groupThreads(needsYou, lookup),
      working: groupThreads(working, lookup), regular: groupThreads(regular, lookup),
      archived: groupThreads(archived, lookup),
    };
  }, [threads.data, archivedThreads.data, projects.data, repos.data, query, project, drafts, threadId]);
  // Keep expansion across virtual row unmounts, independently in each section.
  const [limits, setLimits] = useState<Record<string, number>>({});
  const renderGroup = (section: keyof typeof sections, group: ThreadGroup, measure?: (el: HTMLElement | null) => void, index?: number) => {
    const key = section + ":" + group.id;
    return <ThreadTree key={key} group={group} measure={measure} index={index}
      project={projectOf(group.parent.project_id)} attention={section === "needsYou"}
      limit={limits[key]} setLimit={n => setLimits(prev => ({ ...prev, [key]: n }))}
      row={(t, child, disclosure) => <ThreadRow disclosure={disclosure} t={t} child={child} hasChildren={!child && group.children.length > 0} project={projectOf(t.project_id)}
        refs={refsOf(t.task_id)} env={envOf(t.node_id)} listVisible={!folded}
        hasDraft={t.id !== threadId && drafts.has(t.id) && !t.archived_at} />} />;
  };
  const hasTopSections = sections.needsYou.count > 0 || sections.working.count > 0;
  const hasAnyActive = showNewThreadDraft || sections.draftRows.count > 0 || hasTopSections || sections.regular.count > 0;
  const mobileTranslate = swipeProgress !== null ? `${(swipeProgress - 1) * 100}%` : mobileOpen ? "0%" : "-100%";
  return (
    // The open drawer and side panel are marked on this container (not read
    // with :has(), which re-styles the whole view on every keystroke).
    <div {...swipe} data-drawer-open={mobileOpen || swipeProgress !== null ? "" : undefined}
      className="group/threads keyboard-follow relative flex h-[calc(100dvh_-_4rem_-_1px_-_var(--tabbar))] min-h-0 overflow-hidden sm:h-[calc(100dvh-3rem-2px)] sm:overflow-visible"
      style={{ "--list-w": `${listWidth}px`, "--mobile-x": mobileTranslate } as CSSProperties}>
      {/* An open drawer shows only its own button: the side panel hides this one. */}
      <div className="absolute left-0 top-0 z-40 bg-slate-50 pr-1 dark:bg-canvas sm:-left-4 sm:-top-2 sm:z-30 sm:pl-2 max-lg:group-data-[side-panel-open]/threads:hidden">
        <button type="button" onClick={() => { if (window.innerWidth < 640) setMobileOpen((v) => !v); else foldList(!folded); }}
          aria-label={folded ? "Mostrar lista de hilos" : "Ocultar lista de hilos"} title={folded ? "Mostrar lista de hilos" : "Ocultar lista de hilos"}
          className="grid size-8 place-items-center rounded-md text-slate-600 transition-[background-color,transform] duration-150 hover:bg-slate-100 active:scale-95 dark:text-text-secondary dark:hover:bg-raised">
          <SidebarSimple weight="regular" className="size-4" aria-hidden="true" />
        </button>
      </div>
      <aside inert={!mobileOpen && (folded || window.innerWidth < 640) ? true : undefined} data-drawer-open={mobileOpen || swipeProgress !== null ? "" : undefined}
        onClick={(e) => { if (window.innerWidth < 640 && (e.target as HTMLElement).closest("a")) setMobileOpen(false); }}
        className={`flex min-h-0 w-full shrink-0 flex-col overflow-hidden border-slate-200 dark:border-border max-sm:absolute max-sm:inset-0 max-sm:z-30 max-sm:bg-slate-50 max-sm:dark:bg-canvas max-sm:translate-x-[var(--mobile-x)] ${swipeProgress !== null ? "max-sm:!transition-none" : "max-sm:transition-transform max-sm:duration-[260ms] max-sm:ease-[cubic-bezier(0.22,1,0.36,1)]"} sm:relative ${dragging ? "sm:!transition-none" : ""} sm:-mt-2.5 sm:border-r sm:-ml-4 sm:items-end sm:transition-[width,border-color] sm:duration-[260ms] sm:ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none ${folded ? "sm:w-0 sm:!border-r-0" : "sm:w-[var(--list-w)]"}`}>
        {!folded && <div role="separator" aria-orientation="vertical" aria-label="Redimensionar lista de hilos" onPointerDown={startDrag} onDoubleClick={() => saveWidth(LIST_W)}
          className="absolute inset-y-0 right-0 z-10 hidden w-1.5 translate-x-1/2 cursor-col-resize hover:bg-accent/40 sm:block" />}
        {/* The content keeps its width while the list slides open or closed. */}
        <div className="flex min-h-0 w-full flex-1 flex-col sm:w-[var(--list-w)] sm:shrink-0">
        <div className="flex items-center gap-1.5 px-2 pb-2 pl-10 sm:pl-11">
          <div className="flex min-w-0 flex-1 items-center gap-2 px-1">
            <MagnifyingGlass weight="regular" className="size-4 shrink-0 text-slate-400" />
            <input ref={searchInput} value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Buscar hilo…" aria-label="Buscar hilos"
              className="min-h-9 w-full bg-transparent text-sm !outline-none placeholder:text-slate-400" />
          </div>
          <button type="button" onClick={() => setAddingProject(true)} title="Nuevo proyecto" aria-label="Nuevo proyecto"
            className="grid size-8 shrink-0 place-items-center rounded-lg text-slate-600 hover:bg-slate-100 dark:text-text-secondary dark:hover:bg-raised"><FolderSimplePlus weight="regular" className="size-4" /></button>
          <Link to="/threads" title="Nuevo hilo" aria-label="Nuevo hilo" activeOptions={{ exact: true }}
            className="grid size-8 shrink-0 place-items-center rounded-lg text-slate-600 hover:bg-slate-100 dark:text-text-secondary dark:hover:bg-raised"><Plus weight="regular" className="size-4" /></Link>
        </div>
        <KeptWorktrees />
        <div ref={listScroller} className="min-h-0 flex-1 no-scrollbar overflow-y-auto p-1">
          <ErrorText error={threads.error} />
          {threads.isPending && !threads.data && <p role="status" className="p-3 text-sm text-slate-500 dark:text-muted">Cargando hilos…</p>}
          {(showNewThreadDraft || sections.draftRows.count > 0) && (
            <ul className="space-y-0.5">
              {showNewThreadDraft && newThreadDraft && (
                <NewThreadDraftRow draft={newThreadDraft} project={projectOf(newThreadDraft.project || null)} env={envOf(newThreadDraft.node === "local" ? (local ?? "") : newThreadDraft.node)} />
              )}
              {sections.draftRows.items.map(g => renderGroup("draftRows", g))}
            </ul>
          )}
          {sections.needsYou.count > 0 && (
            <ThreadSection title="Te necesitan" open={needsYouOpen} onOpenChange={setNeedsYouOpen} count={sections.needsYou.count} tone="text-amber-600 dark:text-amber-400">
              {sections.needsYou.items.map(g => renderGroup("needsYou", g))}
            </ThreadSection>
          )}
          {sections.working.count > 0 && (
            <ThreadSection title="Trabajando" open={workingOpen} onOpenChange={setWorkingOpen} count={sections.working.count} tone="text-blue-600 dark:text-blue-400">
              {sections.working.items.map(g => renderGroup("working", g))}
            </ThreadSection>
          )}
          {sections.regular.count > 0 && (
            <ThreadSection title="Hilos" open={regularOpen} onOpenChange={setRegularOpen} count={sections.regular.count} list={false}>
              <VirtualThreads items={sections.regular.items} scroller={listScroller} row={(g, measure, index) => renderGroup("regular", g, measure, index)} />
            </ThreadSection>
          )}
          {threads.isSuccess && !hasAnyActive && <p className="p-3 text-sm text-slate-500 dark:text-muted">No hay hilos activos.</p>}
          <ThreadSection title="Archivados" open={archivedOpen} onOpenChange={setArchivedOpen}
            count={archivedThreads.isSuccess ? sections.archived.count : undefined} list={false}>
            <div className="mt-0.5">
              <ErrorText error={archivedThreads.error} />
              {archivedThreads.isPending && !archivedThreads.data && <p role="status" className="px-2 py-2 text-xs text-slate-500 dark:text-muted">Cargando archivados…</p>}
              {sections.archived.count > 0 && (
                <VirtualThreads items={sections.archived.items} scroller={listScroller} row={(g, measure, index) => renderGroup("archived", g, measure, index)} />
              )}
              {archivedThreads.isSuccess && sections.archived.count === 0 && <p className="px-2 py-2 text-xs text-slate-500 dark:text-muted">No hay hilos archivados.</p>}
            </div>
          </ThreadSection>
        </div>
        </div>
      </aside>
      <section className={`relative flex min-h-0 min-w-0 flex-1 flex-col ${folded ? "sm:ml-2" : ""} sm:transition-[margin] sm:duration-[260ms] sm:ease-[cubic-bezier(0.22,1,0.36,1)]`}>
        <ThreadsFold.Provider value={threadId ? { folded, toggle: () => foldList(!folded) } : null}><Outlet /></ThreadsFold.Provider>
      </section>
      {addingProject && <NewProject onClose={() => setAddingProject(false)} />}
    </div>
  );
}

function ThreadSection({ title, count, open, onOpenChange, tone = "text-slate-500 dark:text-muted", list = true, children }: {
  title: string;
  count: number | undefined;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  tone?: string;
  list?: boolean;
  children: ReactNode;
}) {
  return (
    <section className="mt-4 first:mt-0">
      <button type="button" onClick={() => onOpenChange(!open)} aria-expanded={open}
        className={`flex w-full items-center gap-1.5 rounded-md px-2 py-1 text-left text-[0.6875rem] font-medium uppercase tracking-wider transition-colors hover:bg-slate-100 dark:hover:bg-raised ${tone}`}>
        <span>{title}</span>
        <span aria-hidden="true" className="h-px flex-1 bg-current opacity-75" />
        {count !== undefined && <span className="text-[0.625rem] leading-none tabular-nums opacity-75">{count}</span>}
        <CaretRight weight="bold" className={`size-3 shrink-0 transition-transform duration-150 ${open ? "rotate-90" : ""}`} />
      </button>
      {open && (list ? <ul className="space-y-0.5">{children}</ul> : children)}
    </section>
  );
}

// VirtualThreads mounts only the rows near the visible part of the thread
// list: with hundreds of threads, keeping every row in the DOM made each style
// or layout pass of the page proportionally slower.
function VirtualThreads({ items, scroller, row }: {
  items: ThreadGroup[];
  scroller: RefObject<HTMLDivElement | null>;
  row: (t: ThreadGroup, measure: (el: HTMLElement | null) => void, index: number) => ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null);
  // Where the list starts inside the scroller, after the sections above it.
  const [margin, setMargin] = useState(0);
  useLayoutEffect(() => {
    const s = scroller.current, b = box.current;
    if (!s || !b) return;
    const update = () => setMargin(Math.round(b.getBoundingClientRect().top - s.getBoundingClientRect().top + s.scrollTop));
    update();
    const observer = new ResizeObserver(update);
    // Expanding a tree above the virtual list moves the list during its transition.
    for (const sibling of s.children) if (!sibling.contains(b)) observer.observe(sibling);
    return () => observer.disconnect();
  });
  const virt = useVirtualizer({
    count: items.length, getScrollElement: () => scroller.current, estimateSize: () => 100, overscan: 10,
    scrollMargin: margin, getItemKey: (i) => items[i]?.id ?? i,
  });
  const rows = virt.getVirtualItems();
  return (
    <div ref={box} className="relative" style={{ height: virt.getTotalSize() }}>
      <ul className="absolute inset-x-0 top-0 [&>li]:pb-0.5" style={{ transform: `translateY(${(rows[0]?.start ?? margin) - margin}px)` }}>
        {rows.map((r) => row(items[r.index], virt.measureElement, r.index))}
      </ul>
    </div>
  );
}

// ago writes how long ago something happened: "ahora", "5m", "3h", "2d".
function ago(iso: string) {
  const s = (Date.now() - Date.parse(iso)) / 1000;
  if (!Number.isFinite(s) || s < 60) return "ahora";
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  return `${Math.floor(s / 86400)}d`;
}

// ThreadsHome fills the right side when no thread is open: a new chat.
export function ThreadsHome() {
  const navigate = useNavigate();
  // The main frame pads the right edge too: drop it here so the chat sits centred between the list and the window edge.
  return (
    <div className="relative flex h-full flex-col sm:-mr-4 sm:p-4">
      <div className="relative mx-auto flex w-full min-h-0 flex-1 flex-col sm:max-w-3xl">
        <NewThread centered onCreated={(id) => navigate({ to: "/threads/$threadId", params: { threadId: id } })} />
      </div>
    </div>
  );
}

// NewThreadDraftRow shows an unsent new-thread draft above the thread list.
function NewThreadDraftRow({ draft, project, env }: { draft: NewThreadDraft; project?: Project; env: { name: string; icon?: string; os?: string } }) {
  const firstLine = draft.text.trim().split("\n")[0] || (draft.files.length > 1 ? `${draft.files.length} adjuntos` : draft.files[0]?.name || "Nuevo hilo");
  const branchLabel = draft.mode === "existing" ? (draft.existing ? draft.existing.split(/[/\\]/).pop() : "Worktree") : draft.base;
  const icons = <>
    <span className="flex shrink-0 items-center text-amber-900/70 dark:text-amber-200/70"><EnvIcon {...env} /></span>
    {draft.provider && <ProviderIcon driver={draft.provider} model={draft.model} compact />}
  </>;
  return (
    <li className="relative">
      <Link to="/threads" activeOptions={{ exact: true }}
        className="group flex min-w-0 flex-col gap-0.5 rounded-lg bg-amber-100/90 px-3 py-2.5 transition-colors hover:bg-amber-200/80 dark:bg-amber-500/20 dark:hover:bg-amber-500/30">
        <span className="flex h-5 min-w-0 items-center gap-2 pr-6 text-[0.6875rem] text-amber-900/75 dark:text-amber-200/80">
          <ProjectIcon project={project} className="-mr-1 size-[1.125rem]" />
          <span className="min-w-0 flex-1 truncate text-[0.8125rem] font-medium">{project?.name ?? "Sin proyecto"}</span>
          <span className="shrink-0 font-medium text-amber-800 dark:text-amber-300">Borrador</span>
        </span>
        <span className="flex min-w-0 items-center gap-2">
          <span className="min-w-0 flex-1 truncate text-sm">{firstLine}</span>
          {!branchLabel && icons}
        </span>
        {branchLabel && <span className="flex h-4 min-w-0 items-center gap-2">
          <span className="min-w-0 flex-1 truncate font-mono text-[0.6875rem] text-amber-900/70 dark:text-amber-200/70">{branchLabel}</span>
          {icons}
        </span>}
      </Link>
      <button type="button" onClick={() => clearNewThreadDraft()} title="Descartar borrador" aria-label="Descartar borrador"
        className="absolute right-1.5 top-1.5 z-10 grid size-6 place-items-center rounded-md text-amber-800/80 transition-colors hover:bg-amber-300/60 hover:text-amber-950 dark:text-amber-200/80 dark:hover:bg-amber-400/25 dark:hover:text-amber-100">
        <X weight="regular" className="size-3.5" />
      </button>
    </li>
  );
}

// ThreadRow is one thread of the side list; right click opens its actions.
function ThreadRow({ t, project, refs, env, listVisible, hasDraft, child, hasChildren, disclosure }: { disclosure?: ReactNode; t: Thread; project?: Project; refs: GhRef[]; env: { name: string; icon?: string; os?: string }; listVisible: boolean; hasDraft: boolean; child: boolean; hasChildren?: boolean }) {
  const menu = useThreadMenu(t, { hasChildren, child });
  const offline = t.state_stale;
  const unread = t.unread;
  const chat = threadMode(t) === "chat";
  const icons = <>
    {refs.map((r) => <RefChip key={r.kind} r={r} listVisible={listVisible} />)}
    <span className="flex shrink-0 items-center text-slate-400 dark:text-muted"><EnvIcon {...env} /></span>
    <ProviderIcon driver={t.provider} model={t.model} compact />
  </>;
  const body = child ? (
    <span className="flex h-7 min-w-0 items-center gap-1.5">
      <span className="sr-only">{t.model || t.provider}</span>
      <span title={t.title} className={`min-w-0 flex-1 truncate text-[0.8125rem] ${unread ? "font-semibold" : ""}`}>{t.title || "Hilo"}</span>
      <span className={hasDraft ? "mr-6" : "group-hover/row:invisible group-focus-within/row:invisible"}>
        <ChildStatus t={t} />
      </span>
    </span>
  ) : <>
        {/* Project, then the state: a pending action replaces the time. */}
        <span className={`flex h-5 min-w-0 items-center gap-2 text-[0.6875rem] ${hasDraft ? "pr-6 text-amber-900/75 dark:text-amber-200/80" : "text-slate-500 dark:text-muted"}`}>
          {chat ? <ChatCircle className="-mr-1 size-[1.125rem] shrink-0" /> : <ProjectIcon project={project} className="-mr-1 size-[1.125rem]" />}
          <span className="min-w-0 flex-1 truncate text-[0.8125rem] font-medium">{chat ? "Chat" : project?.name ?? "Sin proyecto"}</span>
          {hasDraft && <span className="shrink-0 font-medium text-amber-800 dark:text-amber-300">Borrador</span>}
          {t.pinned_at && <PushPin weight="fill" className={`size-3 shrink-0 ${hasDraft ? "text-amber-700/70 dark:text-amber-300/70" : "text-slate-400"}`} aria-label="Fijado" />}
          <span className={hasDraft ? "shrink-0" : "shrink-0 group-hover/row:invisible group-focus-within/row:invisible"}>
            <RowState t={t} unread={unread} offline={offline} />
          </span>
        </span>
        {/* Without a branch the last line goes away and its icons join the title. */}
        <span className="flex min-w-0 items-center gap-2">
          <span className={`min-w-0 flex-1 truncate text-sm ${unread ? "font-semibold" : ""}`}>{t.title || "Hilo"}</span>
          {!t.branch && icons}
        </span>
        {t.branch && <span className="flex h-4 min-w-0 items-center gap-2">
          <span className={`min-w-0 flex-1 truncate font-mono text-[0.6875rem] ${hasDraft ? "text-amber-900/70 dark:text-amber-200/70" : "text-slate-500 dark:text-muted"}`}>{t.branch}</span>
          {icons}
        </span>}
  </>;
  const padding = child ? "pl-7 pr-1.5" : disclosure ? "pl-9 pr-3 py-2.5" : "px-3 py-2.5";
  const cardTone = hasDraft
    ? "bg-amber-100/90 group-hover/row:bg-amber-200/80 [&.active]:bg-amber-200 dark:bg-amber-500/20 dark:group-hover/row:bg-amber-500/30 dark:[&.active]:bg-amber-500/35"
    : "group-hover/row:bg-slate-100 dark:group-hover/row:bg-raised/60 [&.active]:bg-slate-200 dark:[&.active]:bg-raised";
  return (
    <div className={`group/row relative ${child ? "[&>button]:top-0.5 [&>button]:right-0.5" : ""}`}>
      {disclosure}
      {/* A thread whose node is offline stays listed but cannot be opened. */}
      {offline ? <div aria-disabled title={`${env.name} no está conectado: este hilo no se puede abrir ahora`} onContextMenu={menu.open}
        className={`flex min-w-0 cursor-not-allowed flex-col gap-0.5 rounded-lg ${padding} opacity-50 ${hasDraft ? "bg-amber-100/90 dark:bg-amber-500/20" : ""}`}>{body}</div>
      : <Link to="/threads/$threadId" params={{ threadId: t.id }} onContextMenu={menu.open}
        className={`group flex min-w-0 flex-col gap-0.5 rounded-lg ${padding} transition-colors ${cardTone}`}>{body}</Link>}
      {hasDraft && (
        <button type="button" onClick={() => clearThreadDraft(t.id)} title="Descartar borrador" aria-label="Descartar borrador"
          className="absolute right-1.5 top-1.5 z-10 grid size-6 place-items-center rounded-md text-amber-800/80 transition-colors hover:bg-amber-300/60 hover:text-amber-950 dark:text-amber-200/80 dark:hover:bg-amber-400/25 dark:hover:text-amber-100">
          <X weight="regular" className="size-3.5" />
        </button>
      )}
      {!hasDraft && (
        t.archived_at ? (
          <button type="button" onClick={menu.unarchive} title="Desarchivar" aria-label="Desarchivar"
            className="absolute right-2 top-2 z-10 grid size-6 place-items-center rounded-md text-slate-500 opacity-0 transition-[opacity,background-color,color] hover:bg-slate-200/80 hover:text-slate-900 focus-visible:opacity-100 group-hover/row:opacity-100 dark:text-muted dark:hover:bg-surface dark:hover:text-white">
            <ArrowBendUpLeft weight="regular" className="size-3.5" />
          </button>
        ) : (
          <button type="button" onClick={menu.archive} title={menu.deletesWorktree ? "Archivar (borra su worktree)" : "Archivar"} aria-label="Archivar"
            className="absolute right-2 top-2 z-10 grid size-6 place-items-center rounded-md text-slate-500 opacity-0 transition-[opacity,background-color,color] hover:bg-slate-200/80 hover:text-slate-900 focus-visible:opacity-100 group-hover/row:opacity-100 dark:text-muted dark:hover:bg-surface dark:hover:text-white">
            <Archive weight="regular" className="size-3.5" />
          </button>
        )
      )}
      {!hasDraft && hasChildren && !t.archived_at && (
        <button type="button" onClick={menu.archiveSubagents} title="Archivar subagentes" aria-label={`Archivar subagentes de ${t.title || "este hilo"}`}
          disabled={menu.pending}
          className="absolute right-9 top-2 z-10 grid size-6 place-items-center rounded-md text-slate-500 opacity-0 transition-[opacity,background-color,color] hover:bg-slate-200/80 hover:text-slate-900 focus-visible:opacity-100 group-hover/row:opacity-100 dark:text-muted dark:hover:bg-surface dark:hover:text-white">
          <Stack weight="regular" className="size-3.5" />
        </button>
      )}
      {menu.menu}
    </div>
  );
}

// RowState shows what a thread needs, or how long ago it was active when it needs nothing.
function RowState({ t, unread, offline }: { t: Thread; unread: boolean; offline?: boolean }) {
  const pill = (dot: ReactNode, label: string, tone: string) => (
    <span className={`inline-flex shrink-0 items-center gap-1.5 font-medium ${tone}`}>{dot}{label}</span>
  );
  if (offline) return pill(<span className="size-2 rounded-full bg-slate-400" />, "Sin conexión", "text-slate-500 dark:text-muted");
  if (t.status === "working") return pill(<span className="size-2.5 animate-spin rounded-full border-2 border-blue-500 border-t-transparent" />, "En marcha", "text-blue-600 dark:text-blue-400");
  if (t.status === "waiting") return pill(<span className="size-2 rounded-full bg-amber-500 motion-safe:animate-pulse" />, "Te necesita", "text-amber-600 dark:text-amber-400");
  if (t.status === "error") return pill(<span className="size-2 rounded-full bg-red-500" />, "Error", "text-red-600 dark:text-red-400");
  if (unread) return pill(<span className="size-2 rounded-full bg-emerald-500" />, "Terminado", "text-emerald-600 dark:text-emerald-400");
  return <span className="shrink-0 tabular-nums text-slate-400">{ago(t.last_activity_at ?? t.created_at)}</span>;
}
