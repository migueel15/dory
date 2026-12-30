import { groupColor, GroupIcon, GroupMenu, useNamedGroups } from "../features/thread/named-groups";
import { compareThreadRollups,isActiveState,orderGroupRollups,rollupPriority,rollupThreads,type RollupState,type ThreadRollup } from "../features/thread/thread-groups";
import { AnimatedTitle } from "../components/animated-title";
import { ContextMenu, type ContextAction } from "../components/context-menu";
import { askConfirm, askConfirmWithOption } from "../components/confirm";
import { ProjectIcon } from "../components/project-icon";
import { Archive,Trash,GitPullRequest,ArrowBendUpLeft,CaretRight,ChatCircle,FolderSimplePlus,MagnifyingGlass,Plus,PushPin,PushPinSlash,SidebarSimple,X } from "@phosphor-icons/react";
import { Icon } from "../components/icon";
import { Link,Outlet,useNavigate,useParams,useSearch } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import { useVirtualizer } from "@tanstack/react-virtual";
import { useEffect,useLayoutEffect,useMemo,useRef,useState,type CSSProperties,type MouseEvent,type ReactNode,type PointerEvent as ReactPointerEvent } from "react";
import { api,repoName,type Project,type Thread } from "../api/client";
import { qk } from "../api/queries/keys";
import { useMesh,useNode,useProjects,useRepositories } from "../api/queries/hooks";
import { needsAttention,snoozed,useThreadList } from "../api/queries/threads";
import { EnvIcon } from "../components/env-icon";
import { useCommand } from "../components/shortcuts";
import { ErrorText } from "../components/ui";
import { ProviderIcon } from "../features/composer/launch-picker";
import { KeptWorktrees } from "../features/settings/kept-worktrees";
import { useThreadMenu } from "../features/thread/thread-menu";
import { createThreadPrefetcher, type ThreadPrefetcher } from "../features/thread/thread-prefetch";
import { ThreadRefs,useThreadRefs,type GhRef } from "../features/thread/thread-refs";
import { storage,storageKeys } from "../lib/storage";
import { useSwipeDrawer } from "../lib/swipe";
import { useMobile } from "../lib/use-mobile";
import { events,useEmitter } from "../lib/store";
import { clearNewThreadDraft,clearThreadDraft,useNewThreadDraft,useThreadDrafts,type NewThreadDraft } from "../lib/thread-drafts";
import { ThreadsFold } from "../lib/threads-fold";
import { useProject } from "../project";
import { threadMode } from "../thread-mode";
import { NewThread } from "./home";
import { NewProject } from "./projects";

const LIST_W = 336;
const LIST_MIN = 240;
const LIST_MAX = 560;
const CHAT_MIN = 320;
const PANEL_RESERVE = 320;
const clampList = (w: number, max = LIST_MAX) => Math.round(Math.min(Math.max(w, LIST_MIN), Math.max(LIST_MIN, max)));

// Threads keeps the list of threads on the left and the open one on the right.
export function Threads() {
  const { threadId, id: externalId } = useParams({ strict: false }) as { threadId?: string; id?: string };
  const isNewThreadRoute = !threadId && !externalId;
  const project = useProject();
  const [query, setQuery] = useState("");
  const [workingOpen, setWorkingOpen] = useState(true);
  const [regularOpen, setRegularOpen] = useState(true);
  const [archivedOpen, setArchivedOpen] = useState(false);
  const [sectionMenu, setSectionMenu] = useState<{ x: number; y: number; actions: ContextAction[]; label: string } | null>(null);
  const qc = useQueryClient();
  const navigate = useNavigate();
  const prefetcher = useMemo(() => createThreadPrefetcher({
    prefetch: (id) => qc.prefetchQuery({ queryKey: qk.thread(id), queryFn: () => api.thread(id), staleTime: 30_000 }),
  }), [qc]);
  useEffect(() => { prefetcher.setActive(threadId); }, [prefetcher, threadId]);
  useEffect(() => () => prefetcher.dispose(), [prefetcher]);

  const runBulk = async (items: ThreadRollup[], kind: "archive" | "unarchive" | "delete", sectionTitle: string) => {
    const list = items.map((i) => i.thread);
    if (!list.length) return;
    const n = list.length;
    const label = n === 1 ? "1 hilo" : `${n} hilos`;
    if (kind === "archive") {
      if (!(await askConfirm(`¿Archivar los ${label} de "${sectionTitle}"?`, "Archivar todos"))) return;
      await Promise.allSettled(list.map((t) => api.threadAction(t.id, { action: "archive", allow_interrupt: true })));
    } else if (kind === "unarchive") {
      if (!(await askConfirm(`¿Desarchivar los ${label} de "${sectionTitle}"?`, "Desarchivar todos", false))) return;
      await Promise.allSettled(list.map((t) => api.threadAction(t.id, { action: "unarchive" })));
    } else {
      const hasWorktree = list.some((t) => !!t.branch);
      let keepWorktree = true;
      const msg = `¿Eliminar permanentemente los ${label} de "${sectionTitle}"? Se borrarán de todos los nodos, con sus imágenes, vídeos y archivos propios, y no se puede deshacer.`;
      if (hasWorktree) {
        const res = await askConfirmWithOption(msg, "Eliminar también sus worktrees y cambios locales", "Eliminar todos", true);
        if (!res) return;
        keepWorktree = !res.checked;
      } else if (!(await askConfirm(msg, "Eliminar todos"))) {
        return;
      }
      await Promise.allSettled(list.map((t) => api.threadAction(t.id, { action: "delete", keep_worktree: keepWorktree })));
    }
    qc.invalidateQueries({ queryKey: qk.threads() });
    qc.invalidateQueries({ queryKey: qk.threads("archived") });
    if (threadId && list.some((t) => t.id === threadId)) {
      if (kind === "unarchive") {
        qc.invalidateQueries({ queryKey: qk.thread(threadId) });
      } else {
        navigate({ to: "/threads" });
      }
    }
  };

  const openSectionMenu = (e: MouseEvent, title: string, items: ThreadRollup[], archived = false) => {
    if (!items.length) return;
    e.preventDefault();
    const actions: ContextAction[] = archived
      ? [
          { icon: <Icon icon={ArrowBendUpLeft} />, label: `Desarchivar todos (${items.length})`, run: () => void runBulk(items, "unarchive", title) },
          { icon: <Icon icon={Trash} />, label: `Eliminar todos (${items.length})`, run: () => void runBulk(items, "delete", title), danger: true, separated: true },
        ]
      : [
          { icon: <Icon icon={Archive} />, label: `Archivar todos (${items.length})`, run: () => void runBulk(items, "archive", title) },
          { icon: <Icon icon={Trash} />, label: `Eliminar todos (${items.length})`, run: () => void runBulk(items, "delete", title), danger: true, separated: true },
        ];
    setSectionMenu({ x: e.clientX, y: e.clientY, actions, label: `Acciones de ${title}` });
  };
  const [listScroller, setListScroller] = useState<HTMLDivElement | null>(null);
  const frame = useRef<HTMLDivElement>(null);
  const [frameWidth, setFrameWidth] = useState(0);
  useLayoutEffect(() => {
    const el = frame.current;
    if (!el) return;
    const update = () => setFrameWidth(el.clientWidth);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  const [addingProject, setAddingProject] = useState(false);
  // On desktop the thread list folds away while a thread is open; remembered in this browser.
  const [listFolded, setListFolded] = useState(() => { try { return storage.get(storageKeys.threadsFolded) === "1"; } catch { return false; } });
  const foldList = (v: boolean) => { setListFolded(v); try { storage.set(storageKeys.threadsFolded, v ? "1" : "0"); } catch { /* per-browser only */ } };
  // On mobile the thread list is a full-screen drawer closed by default,
  // opened via the top-left button or by swiping right (and closed by swiping left).
  const mobile = useMobile();
  const [mobileOpen, setMobileOpen] = useState(false);
  // Swipes are ignored inside tables, code blocks and other sideways scrollers.
  const { progress: swipeProgress, handlers: swipe } = useSwipeDrawer({ side: "left", open: mobileOpen, setOpen: setMobileOpen });
  useEffect(() => { setMobileOpen(false); }, [threadId]);
  useEffect(() => { if (!mobile) setMobileOpen(false); }, [mobile]);
  const toggleList = () => {
    if (mobile) setMobileOpen((v) => !v);
    else foldList(!listFolded);
  };
  const searchInput = useRef<HTMLInputElement>(null);
  useEmitter(events.focusThreadSearch, () => {
    if (mobile) setMobileOpen(true);
    else foldList(false);
    requestAnimationFrame(() => searchInput.current?.focus());
  });
  useEmitter(events.toggleThreadList, toggleList);
  const folded = listFolded;
  useCommand("thread-list", toggleList);
  // The list width is dragged from its right edge and kept per browser; the
  // effective width is limited to leave room for the chat and the side panel.
  const [listWidth, setListWidth] = useState(() => { try { return clampList(Number(storage.get(storageKeys.threadsWidth)) || LIST_W); } catch { return LIST_W; } });
  const listMax = frameWidth > 0 ? Math.min(LIST_MAX, frameWidth - CHAT_MIN) : LIST_MAX;
  const listMaxWithPanel = frameWidth > 0 ? Math.min(LIST_MAX, frameWidth - CHAT_MIN - PANEL_RESERVE) : LIST_MAX;
  const effectiveListWidth = clampList(listWidth, listMax);
  const effectiveListWidthWithPanel = clampList(listWidth, listMaxWithPanel);
  const [dragging, setDragging] = useState(false);
  const saveWidth = (w: number) => { setListWidth(w); try { storage.set(storageKeys.threadsWidth, String(w)); } catch { /* per-browser only */ } };
  const startDrag = (e: ReactPointerEvent) => {
    e.preventDefault();
    const x0 = e.clientX;
    const panelOpen = !!frame.current && window.matchMedia("(min-width: 1024px)").matches && frame.current.hasAttribute("data-side-panel-open");
    const max = panelOpen ? listMaxWithPanel : listMax;
    const pref0 = listWidth;
    const w0 = clampList(pref0, max);
    let w = w0;
    setDragging(true);
    const move = (ev: PointerEvent) => {
      const next = clampList(w0 + ev.clientX - x0, max);
      if (next !== w) { w = next; setListWidth(w); }
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      document.body.style.cursor = "";
      setDragging(false);
      if (w !== w0) saveWidth(w);
      else if (pref0 !== w0) setListWidth(pref0);
    };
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
      return matchesQuery(t);
    };
    const allActive = (threads.data ?? []).filter(t => !t.archived_at && !t.settled_at && !snoozed(t));
    const rollups = rollupThreads(allActive, lookup, needsAttention);

    const active: ThreadRollup[] = [];
    for (const item of rollups.values()) {
      if (!matches(item.thread)) continue;
      active.push(item);
    }

    active.sort((a, b) => compareThreadRollups(a, b, { drafts, currentThreadId: threadId }));

    const archived: ThreadRollup[] = (archivedThreads.data ?? [])
      .filter((t) => !t.parent_id && !!t.archived_at && matches(t))
      .sort(byRecency)
      .map((thread) => ({ thread, state: "idle", hasActiveChildren: false }));

    return { active, archived };
  }, [threads.data, archivedThreads.data, projects.data, repos.data, query, project, drafts, threadId]);
  const listShown = mobile ? mobileOpen : !listFolded;
  const drawerOpen = mobile && (mobileOpen || swipeProgress !== null);
  const named = useNamedGroups(
    ids => {
      if (!threadId) return;
      const current = [...(threads.data ?? []), ...(archivedThreads.data ?? [])].find(t => t.id === threadId);
      if (ids.includes(current?.parent_id || threadId)) void navigate({ to: "/threads" });
    },
    (groupId, projectId) => {
      setMobileOpen(false);
      void navigate({ to: "/threads", search: { group: groupId, project: projectId } });
    },
  );
  const renderItem = (item: ThreadRollup, measure?: (el: HTMLElement | null) => void, index?: number, row?: ReturnType<typeof named.previewGroup>["rows"][number], foldedRow?: string) => {
    const t = item.thread;
    // Keep the native drag source mounted as its measured height closes.
    const collapseSource = index !== undefined && named.source === t.id;
    const body = <ThreadRow t={t} state={item.state} hasChildren={item.hasActiveChildren} project={projectOf(t.project_id)}
          refs={refsOf(t.id, t.task_id)} env={envOf(t.node_id)} listVisible={listShown}
          hasDraft={t.id !== threadId && drafts.has(t.id) && !t.archived_at} prefetcher={prefetcher} />;
    return (
      <li key={t.id} inert={foldedRow && t.id !== foldedRow ? true : undefined} data-current-row={row && t.id === (foldedRow ?? selectedRoot) ? true : undefined} ref={measure} data-index={index} data-loose-thread={index !== undefined || undefined}
        style={collapseSource ? { height: 0, paddingBottom: 0, opacity: 0, overflow: "hidden", pointerEvents: "none" }
          : row?.hidden ? { height: row.collapsed ? 0 : named.height, overflow: "hidden" } : undefined}
        data-group-thread={t.archived_at ? undefined : t.id} data-thread-title={t.title || "Sin título"} className="relative">
        {row ? (
          <>
            {!row.hidden && <span aria-hidden style={row.style}
              className="group-connector pointer-events-none absolute inset-y-0 -left-3 w-3.5 text-slate-300 dark:text-border-strong">
              <svg width="14" height="24" fill="none" stroke="currentColor">
                <path ref={drawGroupBranch} pathLength="1" d="M.5 14.5 Q.5 22.5 8.5 22.5 H14" />
              </svg>
            </span>}
            <div draggable className="group-member" style={row.style}>{body}</div>
          </>
        ) : <>{named.indicator(t.id)}<div draggable={!t.archived_at} data-pair-body>{body}</div></>}
      </li>
    );
  };
  const selectedRoot = threads.data?.find(t => t.id === threadId)?.parent_id || threadId;
  // Keep the single-row layout while native details closes after navigation.
  // Expanding the group restores its full layout, even if selection changed.
  const [foldedRows, setFoldedRows] = useState<Record<string, string>>({});
  useLayoutEffect(() => {
    const next: Record<string, string> = {};
    for (const group of named.groups) {
      if (named.isOpen(group)) continue;
      const id = selectedRoot && named.membership.get(selectedRoot) === group.id ? selectedRoot : foldedRows[group.id];
      if (id && group.thread_ids.includes(id)) next[group.id] = id;
    }
    if (Object.keys(next).length !== Object.keys(foldedRows).length || Object.keys(next).some(id => next[id] !== foldedRows[id])) {
      setFoldedRows(next);
    }
  }, [named.groups, named.isOpen, named.membership, selectedRoot, foldedRows]);
  const activeByID = new Map(sections.active.map(item => [item.thread.id, item]));
  const ungrouped = sections.active.filter(item => !named.membership.has(item.thread.id));
  const groupIds = useMemo(() => named.groups.map(g => g.id), [named.groups]);
  useListReorderAnimation(named.groupList, listScroller, groupIds, `${project ?? ""}\0${query}`, Boolean(named.moving || named.source), "threadGroup");
  const hasAnyActive = showNewThreadDraft || sections.active.length > 0;
  const mobileTranslate = swipeProgress !== null ? `${(swipeProgress - 1) * 100}%` : mobileOpen ? "0%" : "-100%";
  return (
    // The open drawer and side panel are marked on this container (not read
    // with :has(), which re-styles the whole view on every keystroke).
    <div ref={frame} {...swipe} data-drawer-open={drawerOpen ? "" : undefined}
      className="group/threads keyboard-follow relative flex h-[calc(100dvh_-_var(--page-chrome)_-_var(--tabbar))] min-h-0 overflow-hidden sm:h-[calc(100dvh-3rem-2px)] sm:overflow-visible"
      style={{ "--list-w": `${effectiveListWidth}px`, "--list-w-panel": `${effectiveListWidthWithPanel}px`, "--mobile-x": mobileTranslate } as CSSProperties}>
      <div className="absolute left-0 top-0 z-[35] bg-slate-50 pr-1 dark:bg-canvas sm:-left-4 sm:-top-2 sm:z-30 sm:pl-2">
        <button type="button" onClick={toggleList}
          aria-label={listShown ? "Ocultar lista de hilos" : "Mostrar lista de hilos"} title={listShown ? "Ocultar lista de hilos" : "Mostrar lista de hilos"} aria-pressed={listShown}
          className={`grid size-8 place-items-center rounded-md text-slate-600 transition-[background-color,transform] duration-150 hover:bg-slate-100 active:scale-95 dark:text-text-secondary dark:hover:bg-raised ${listShown ? "bg-slate-100 dark:bg-raised" : ""}`}>
          <Icon icon={SidebarSimple} className="size-4" aria-hidden="true" />
        </button>
      </div>
      <aside inert={!listShown ? true : undefined} data-drawer-open={drawerOpen ? "" : undefined}
        onClick={(e) => { if (mobile && (e.target as HTMLElement).closest("a")) setMobileOpen(false); }}
        className={`flex min-h-0 w-full shrink-0 flex-col overflow-hidden border-slate-200 dark:border-border max-sm:absolute max-sm:inset-0 max-sm:z-30 max-sm:bg-slate-50 max-sm:dark:bg-canvas max-sm:translate-x-[var(--mobile-x)] ${swipeProgress !== null ? "max-sm:!transition-none" : "max-sm:transition-transform max-sm:duration-[260ms] max-sm:ease-[cubic-bezier(0.22,1,0.36,1)]"} sm:relative ${dragging ? "sm:!transition-none" : ""} sm:-mt-4 sm:-mb-4 sm:border-r sm:-ml-4 sm:items-end sm:transition-[width,border-color] sm:duration-[260ms] sm:ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none ${folded ? "sm:w-0 sm:!border-r-0" : "sm:w-[var(--list-w)] lg:group-data-[side-panel-open]/threads:w-[var(--list-w-panel)]"}`}>
        {/* The content keeps its width while the list slides open or closed. */}
        <div className="flex min-h-0 w-full flex-1 flex-col sm:w-[var(--list-w)] sm:shrink-0 sm:pt-2 lg:group-data-[side-panel-open]/threads:w-[var(--list-w-panel)]">
        <div className="flex items-center gap-1.5 px-2 pb-2 pl-10 sm:pl-11">
          <div className="flex min-w-0 flex-1 items-center gap-2 px-1">
            <Icon icon={MagnifyingGlass} className="size-4 shrink-0" />
            <input ref={searchInput} value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Buscar hilo…" aria-label="Buscar hilos"
              className="h-8 w-full bg-transparent text-sm !outline-none placeholder:text-slate-400" />
          </div>
          <button type="button" onClick={() => setAddingProject(true)} title="Nuevo proyecto" aria-label="Nuevo proyecto"
            className="grid size-8 shrink-0 place-items-center rounded-lg text-slate-600 hover:bg-slate-100 dark:text-text-secondary dark:hover:bg-raised"><Icon icon={FolderSimplePlus} className="size-4" /></button>
          <Link to="/threads" title="Nuevo hilo" aria-label="Nuevo hilo" activeOptions={{ exact: true }}
            className="grid size-8 shrink-0 place-items-center rounded-lg text-slate-600 hover:bg-slate-100 dark:text-text-secondary dark:hover:bg-raised"><Icon icon={Plus} className="size-4" /></Link>
        </div>
        <ErrorText error={named.error} />
        <KeptWorktrees />
        <div {...named.drag} ref={setListScroller} className="min-h-0 flex-1 no-scrollbar overflow-y-auto overscroll-contain p-1 [overflow-anchor:none]">
          <ErrorText error={threads.error} />
          {threads.isPending && !threads.data && <p role="status" className="p-3 text-sm text-slate-500 dark:text-muted">Cargando hilos…</p>}
          <GroupMenu.Provider value={named.menu}>
          <div className="relative" ref={named.groupList}>
            {named.groups.map((g, index) => {
              const members = orderGroupRollups(
                g.thread_ids.map(id => activeByID.get(id)).filter(item => item !== undefined),
                named.sessionOrder[g.id],
                { drafts, currentThreadId: threadId },
              );
              named.setDisplayedOrder(g.id, members.map(item => item.thread.id));
              const preview = named.previewGroup(g.id, members.map(item => item.thread.id));
              if (!members.length && query.trim()) return null;
              const expanded = named.isOpen(g);
              const keepSelected = !expanded && members.some(item => item.thread.id === selectedRoot);
              const foldedRow = expanded ? undefined : keepSelected ? selectedRoot : foldedRows[g.id];
              return <div key={g.id} data-menu-open={named.menuGroup === g.id || undefined} data-thread-group={g.id} data-group-index={index} style={{ ...named.groupStyle(index), "--group-color": groupColor(g.color) } as CSSProperties & Record<"--group-color", string>}
                data-sorting={named.origin === g.id || named.over === g.id || undefined}
                className={named.moving ? "relative motion-safe:transition-transform motion-safe:duration-200" : "relative"}>
                <details open={named.moving?.id !== g.id && (expanded || keepSelected)} data-folded={foldedRow} data-stack={foldedRow ? 2 : undefined} className="group/header">
                  <summary aria-expanded={expanded} {...named.groupHandle(g.id, index)} onClick={e => named.toggleGroup(e, g)}
                    onContextMenu={e => named.openGroupMenu(g.id, e)}
                    className="flex h-9 cursor-pointer list-none items-center gap-2 py-2 pl-3 pr-2 text-sm font-medium" style={{ color: groupColor(g.color) }}>
                    <GroupIcon group={g} />
                    <span className={named.renaming === g.id ? "sr-only" : "flex min-w-0 flex-1 items-center gap-1.5"}>
                      <span className="truncate"><AnimatedTitle id={g.id} text={g.name} /></span>
                      {g.pinned && named.renaming !== g.id && (
                        <button
                          type="button"
                          onClick={(e) => { e.preventDefault(); e.stopPropagation(); named.unpinGroup(g.id); }}
                          title="Desfijar"
                          aria-label="Desfijar"
                          className="group/pin grid size-4 shrink-0 cursor-pointer place-items-center rounded text-slate-400 transition-colors hover:text-slate-700 dark:text-muted dark:hover:text-text"
                        >
                          <Icon icon={PushPin} weight="fill" className="size-3 group-hover/pin:hidden" />
                          <Icon icon={PushPinSlash} className="hidden size-3 group-hover/pin:block" />
                        </button>
                      )}
                    </span>
                    {named.renaming !== g.id && <GroupSummary members={members} collapsed={!expanded} count={preview.count} refsOf={refsOf} />}
                  </summary>
                  <GroupRows last={preview.rows.findIndex(row => row.last)} padding={named.over === g.id ? named.height : 0}
                    shift={preview.rows.find(row => row.last)?.shift ?? 0} folded={Boolean(foldedRow)}
                    scroller={listScroller} itemIds={members.map(m => m.thread.id)}
                    filterKey={`${project ?? ""}\0${query}`} dragActive={Boolean(named.moving || named.source)}>
                    {members.map((item, i) => renderItem(item, undefined, undefined, preview.rows[i], foldedRow))}
                  </GroupRows>
                  {!members.length && named.over !== g.id && <p className="px-4 pb-2 text-xs text-slate-500 dark:text-muted">Añade hilos desde su menú «Grupo».</p>}
                </details>
                {named.renaming === g.id ? named.rename(g) : <div className="group-actions absolute right-1 top-1">{named.controls(g, index)}</div>}
              </div>;
            })}
          </div>
          {showNewThreadDraft && newThreadDraft && (
            <ul className="space-y-0.5">
              <NewThreadDraftRow draft={newThreadDraft} project={projectOf(newThreadDraft.project || null)} env={envOf(newThreadDraft.node === "local" ? (local ?? "") : newThreadDraft.node)} />
            </ul>
          )}
          {ungrouped.length > 0 && listScroller && (
            <VirtualThreads returning={named.returning} setReturning={named.setReturning} items={ungrouped} scroller={listScroller}
              filterKey={`${project ?? ""}\0${query}`} dragActive={Boolean(named.moving || named.source)}
              row={(item, measure, index) => renderItem(item, measure, index)} />
          )}
          </GroupMenu.Provider>
          {threads.isSuccess && !hasAnyActive && <p className="p-3 text-sm text-slate-500 dark:text-muted">No hay hilos activos.</p>}
          <ThreadSection title="Archivados" open={archivedOpen} onOpenChange={setArchivedOpen}
            list={false}
            onContextMenu={(e) => openSectionMenu(e, "Archivados", sections.archived, true)}>
            <div className="mt-0.5">
              <ErrorText error={archivedThreads.error} />
              {archivedThreads.isPending && !archivedThreads.data && <p role="status" className="px-2 py-2 text-xs text-slate-500 dark:text-muted">Cargando archivados…</p>}
              {named.archived.map(g => {
                const members = sections.archived.filter(item => g.thread_ids.includes(item.thread.id));
                if (!members.length) return null;
                const expanded = named.isOpen(g);
                const selected = !expanded && members.find(item => item.thread.id === threadId);
                return <div key={g.id}>
                  <details open={expanded} className="group/header">
                    <summary onClick={e => named.toggleGroup(e, g)} style={{ color: groupColor(g.color) }}
                      className="flex cursor-pointer list-none items-center gap-2 py-2 pl-3 pr-2 text-xs font-medium">
                      <GroupIcon group={g} />
                      <span className="min-w-0 flex-1 truncate"><AnimatedTitle id={g.id} text={g.name} /></span>
                      <GroupSummary members={members} collapsed={false} count={members.length} refsOf={refsOf} />
                    </summary>
                    <ul className="ml-2">{members.map(item => item === selected ? null : renderItem(item))}</ul>
                  </details>
                  {selected && <ul className="ml-2">{renderItem(selected)}</ul>}
                </div>;
              })}
              {sections.archived.length > 0 && (
                <ul className="space-y-0.5">{sections.archived.filter(item => !named.archivedIDs.has(item.thread.id)).map((item) => renderItem(item))}</ul>
              )}
              {archivedThreads.isSuccess && sections.archived.length === 0 && <p className="px-2 py-2 text-xs text-slate-500 dark:text-muted">No hay hilos archivados.</p>}
            </div>
          </ThreadSection>
        </div>
        </div>
      </aside>
      {!folded && <div role="separator" aria-orientation="vertical" aria-label="Redimensionar lista de hilos" onPointerDown={startDrag} onDoubleClick={() => saveWidth(LIST_W)}
        className="group relative z-20 hidden shrink-0 cursor-col-resize sm:-mt-4 sm:-mb-4 sm:-mx-1 sm:flex sm:w-2 sm:justify-center">
        <span className="h-full w-0.5 bg-transparent transition-colors group-hover:bg-slate-400/80 dark:group-hover:bg-border-strong" />
      </div>}
      <section className={`relative flex min-h-0 min-w-0 flex-1 flex-col ${folded ? "sm:ml-2" : ""} sm:transition-[margin] sm:duration-[260ms] sm:ease-[cubic-bezier(0.22,1,0.36,1)]`}>
        <ThreadsFold.Provider value={threadId ? { folded, toggle: () => foldList(!folded) } : null}><Outlet /></ThreadsFold.Provider>
      </section>
      {addingProject && <NewProject onClose={() => setAddingProject(false)} />}
      {named.editor}
      {sectionMenu && <ContextMenu x={sectionMenu.x} y={sectionMenu.y} label={sectionMenu.label} actions={sectionMenu.actions} onClose={() => setSectionMenu(null)} />}
    </div>
  );
}

// A single line belongs to the list. Only the curved branches move with rows.
function GroupSummary({ members, collapsed, count, refsOf }: {
  members: ThreadRollup[]; collapsed: boolean; count: number; refsOf: ReturnType<typeof useThreadRefs>;
}) {
  const pulls = new Set<string>();
  let status: ThreadRollup | undefined;
  const priority = (item: ThreadRollup) => item.state === "working" ? 2
    : item.state === "waiting-subagents" ? 3 : item.state === "idle" ? 4 : rollupPriority(item.state);
  for (const item of members) {
    const t = item.thread;
    for (const ref of refsOf(t.id, t.task_id)) {
      if (ref.kind === "pull") pulls.add(`${ref.repo ?? ""}#${ref.number}`);
    }
    if (!collapsed || t.state_stale || (item.state === "idle" && !t.unread)) continue;
    if (!status || priority(item) < priority(status)) status = item;
  }
  return <span className="group-summary flex shrink-0 items-center gap-2 text-xs font-normal tabular-nums text-slate-500 dark:text-muted">
    {pulls.size > 0 && <span className="inline-flex items-center gap-0.5" title={[...pulls].join("\n")} aria-label={`${pulls.size} PR asociadas`}>
      <Icon icon={GitPullRequest} className="size-3.5" />{pulls.size}
    </span>}
    <span className="group-count grid min-w-5 place-items-center">
      {status ? <RowState t={status.thread} state={status.state} unread={status.thread.unread} compact />
        : <span aria-label={`${count} hilos`}>{count}</span>}
    </span>
  </span>;
}

function GroupRows({ last, shift, padding, folded, scroller, itemIds, filterKey, dragActive, children }: {
  last: number; shift: number; padding: number; folded: boolean;
  scroller: HTMLDivElement | null; itemIds: string[]; filterKey: string; dragActive: boolean;
  children: ReactNode;
}) {
  const ref = useRef<HTMLUListElement>(null);
  useListReorderAnimation(ref, scroller, itemIds, filterKey, folded || dragActive);
  useLayoutEffect(() => {
    const list = ref.current!;
    const update = () => {
      if (folded) {
        const rows = Array.from(list.children) as HTMLElement[];
        const current = rows.find(r => r.hasAttribute("data-current-row")) ?? null;
        const currentEnd = current ? current.offsetTop + 15 : 15;
        let visibleLast: HTMLElement | null = null;
        for (let i = rows.length - 1; i >= 0; i--) {
          if (rows[i].offsetHeight > 0) { visibleLast = rows[i]; break; }
        }
        let end = currentEnd;
        if (visibleLast && visibleLast !== current) {
          const h = visibleLast.offsetHeight;
          const target = visibleLast.offsetTop + 15;
          end = h >= 15 ? target : currentEnd + (target - currentEnd) * (h / 15);
        }
        list.style.setProperty("--line-height", `${Math.max(0, end)}px`);
        return;
      }
      const row = list.children.item(last) as HTMLElement | null;
      const end = row ? row.offsetTop + shift + 15 : 0;
      list.style.setProperty("--line-height", `${Math.max(0, end)}px`);
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(list);
    for (const row of list.children) observer.observe(row);
    return () => observer.disconnect();
  }, [last, shift, folded, children]);
  return <ul ref={ref} className="thread-group-rows relative ml-5 pl-3 before:text-slate-300 dark:before:text-border-strong [&>li]:pb-0.5"
    style={{ paddingBottom: padding }}>{children}</ul>;
}

// A stable ref runs for newly mounted branches, not for keyed rows moved by React.
function drawGroupBranch(path: SVGPathElement | null) {
  if (!path || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  path.animate(
    [{ strokeDasharray: "1", strokeDashoffset: "1" }, { strokeDasharray: "1", strokeDashoffset: "0" }],
    { duration: 240, easing: "ease-out" },
  );
}

function ThreadSection({ title, open, onOpenChange, list = true, onContextMenu, children }: {
  title: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  list?: boolean;
  onContextMenu?: (e: MouseEvent) => void;
  children: ReactNode;
}) {
  return (
    <section className="mt-3 first:mt-0">
      <button type="button" onClick={() => onOpenChange(!open)} onContextMenu={onContextMenu} aria-expanded={open}
        className="flex w-full cursor-pointer items-center gap-1 px-2 py-1.5 text-left text-xs font-medium text-slate-500 transition-colors hover:text-slate-700 dark:text-muted dark:hover:text-zinc-200">
        <span>{title}</span>
        <Icon icon={CaretRight} className={`size-3 shrink-0 transition-transform duration-150 ${open ? "rotate-90" : ""}`} />
      </button>
      {open && (list ? <ul className="space-y-0.5">{children}</ul> : children)}
    </section>
  );
}

// Animates thread rows or group blocks smoothly (FLIP) when their order
// changes, skipping off-screen items and respecting reduced-motion preferences.
function useListReorderAnimation(
  listRef: React.RefObject<HTMLElement | null>,
  scroller: HTMLDivElement | null,
  itemIds: string[],
  filterKey: string,
  disabled: boolean,
  dataAttr: "groupThread" | "threadGroup" = "groupThread",
) {
  const prevRef = useRef<{
    filterKey: string;
    order: string[];
    indexById: Map<string, number>;
    positions: Map<string, { top: number; height: number }>;
  } | null>(null);
  const animsRef = useRef<Map<string, Animation>>(new Map());

  useLayoutEffect(() => {
    const list = listRef.current;
    if (!list || !scroller) return;

    const prev = prevRef.current;
    const orderChanged = prev !== null && (
      prev.order.length !== itemIds.length ||
      prev.order.some((id, i) => id !== itemIds[i])
    );

    const measureAll = (skipAnimated: boolean) => {
      const scrollerTop = scroller.getBoundingClientRect().top;
      const scrollTop = scroller.scrollTop;
      const positions = new Map<string, { top: number; height: number }>();
      const elements = new Map<string, HTMLElement>();
      for (const child of list.children) {
        if (!(child instanceof HTMLElement)) continue;
        const id = child.dataset[dataAttr];
        if (!id) continue;
        elements.set(id, child);
        if (skipAnimated && animsRef.current.has(id)) {
          const existing = prev?.positions.get(id);
          if (existing) positions.set(id, existing);
          continue;
        }
        const rect = child.getBoundingClientRect();
        positions.set(id, { top: rect.top - scrollerTop + scrollTop, height: rect.height });
      }
      return { positions, elements };
    };

    if (!orderChanged) {
      const { positions } = measureAll(true);
      const indexById = new Map(itemIds.map((id, i) => [id, i]));
      prevRef.current = { filterKey, order: itemIds, indexById, positions };
      return;
    }

    for (const anim of animsRef.current.values()) anim.cancel();
    animsRef.current.clear();

    const { positions, elements } = measureAll(false);
    const indexById = new Map(itemIds.map((id, i) => [id, i]));

    const shouldAnimate =
      !disabled &&
      prev.filterKey === filterKey &&
      scroller.clientHeight > 0 &&
      !window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    if (shouldAnimate) {
      const viewTop = scroller.scrollTop;
      const viewBottom = viewTop + scroller.clientHeight;
      const isVisible = (top: number, height: number) => top + height > viewTop && top < viewBottom;
      const timing: KeyframeAnimationOptions = { duration: 300, easing: "cubic-bezier(0.22, 1, 0.36, 1)" };

      for (const [id, pos] of positions) {
        const el = elements.get(id);
        if (!el) continue;
        const newVis = isVisible(pos.top, pos.height);
        const oldPos = prev.positions.get(id);
        const oldVis = oldPos ? isVisible(oldPos.top, oldPos.height) : false;
        if (!newVis && !oldVis) continue;

        let keyframes: Keyframe[] | null = null;
        if (oldPos && oldVis && newVis) {
          const deltaY = oldPos.top - pos.top;
          if (Math.abs(deltaY) >= 1) {
            const jumpingOver = Math.abs(deltaY) > pos.height * 1.1;
            keyframes = jumpingOver
              ? [{ transform: `translate3d(0, ${deltaY}px, 0)`, zIndex: 10 }, { transform: "translate3d(0, 0, 0)", zIndex: 10 }]
              : [{ transform: `translate3d(0, ${deltaY}px, 0)` }, { transform: "translate3d(0, 0, 0)" }];
          }
        } else if (newVis && !oldVis) {
          const oldIndex = prev.indexById.get(id);
          const newIndex = indexById.get(id);
          if (oldIndex === undefined || (newIndex !== undefined && oldIndex !== newIndex)) {
            const fromBelow = oldIndex === undefined ? true : oldIndex > (newIndex ?? 0);
            const offset = fromBelow ? 32 : -32;
            keyframes = [
              { transform: `translate3d(0, ${offset}px, 0)`, opacity: 0.2 },
              { transform: "translate3d(0, 0, 0)", opacity: 1 },
            ];
          }
        }

        if (keyframes) {
          const anim = el.animate(keyframes, timing);
          animsRef.current.set(id, anim);
          anim.onfinish = anim.oncancel = () => {
            if (animsRef.current.get(id) === anim) animsRef.current.delete(id);
          };
        }
      }
    }

    prevRef.current = { filterKey, order: itemIds, indexById, positions };
  });
}

// VirtualThreads mounts only the rows near the visible part of the thread
// list: with hundreds of threads, keeping every row in the DOM made each style
// or layout pass of the page proportionally slower.
function VirtualThreads({ items, scroller, row, returning, setReturning, filterKey, dragActive }: Pick<ReturnType<typeof useNamedGroups>, "returning" | "setReturning"> & {
  items: ThreadRollup[];
  scroller: HTMLDivElement;
  filterKey: string;
  dragActive: boolean;
  row: (item: ThreadRollup, measure: (el: HTMLElement | null) => void, index: number) => ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const itemIds = useMemo(() => items.map((item) => item.thread.id), [items]);
  useListReorderAnimation(listRef, scroller, itemIds, filterKey, dragActive || Boolean(returning));
  // Where the list starts inside the scroller, after the sections above it.
  const [margin, setMargin] = useState(0);
  useLayoutEffect(() => {
    const s = scroller, b = box.current;
    if (!s || !b) return;
    const update = () => {
      const next = Math.round(b.getBoundingClientRect().top - s.getBoundingClientRect().top + s.scrollTop);
      setMargin((prev) => (prev === next ? prev : next));
    };
    update();
    const observer = new ResizeObserver(update);
    for (const sibling of s.children) {
      if (sibling.contains(b)) break;
      observer.observe(sibling);
    }
    return () => observer.disconnect();
  }, [scroller]);
  const [initialRect] = useState(() => ({ width: scroller.clientWidth, height: scroller.clientHeight }));
  const virt = useVirtualizer({
    count: items.length, getScrollElement: () => scroller, estimateSize: () => 68, overscan: 10,
    initialRect, scrollMargin: margin, getItemKey: (i) => items[i]?.thread.id ?? i,
  });
  const rows = virt.getVirtualItems();
  // Animate only the visible part of the return. Never scroll to mount a
  // distant destination or resize an offscreen row above the viewport.
  useLayoutEffect(() => {
    if (!returning) return;
    const index = items.findIndex(item => item.thread.id === returning.id);
    if (index < 0) return;
    setReturning(null);
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const li = box.current?.querySelector<HTMLElement>(`[data-index="${index}"]`);
    const card = li?.querySelector<HTMLElement>("[data-thread-card]");
    const bounds = scroller.getBoundingClientRect();
    const list = box.current?.getBoundingClientRect();
    const target = card?.getBoundingClientRect();
    const visible = target && target.bottom > bounds.top && target.top < bounds.bottom;
    const ghost = card ? card.cloneNode(true) as HTMLElement : returning.card;
    if (!ghost) return;
    const clip = document.createElement("div");
    clip.inert = true;
    clip.className = "fixed pointer-events-none z-50 overflow-hidden";
    Object.assign(clip.style, {
      left: `${bounds.left}px`, top: `${bounds.top}px`, width: `${bounds.width}px`, height: `${bounds.height}px`,
    });
    ghost.className = "absolute left-0 top-0 pointer-events-none rounded-lg bg-white dark:bg-raised";
    ghost.style.width = `${target?.width ?? list?.width ?? scroller.clientWidth}px`;
    clip.appendChild(ghost);
    document.body.appendChild(clip);
    const timing = { duration: 240, easing: "cubic-bezier(0.2, 0, 0, 1)" };
    if (visible && li) {
      li.animate([
        { height: "0px", paddingBottom: "0px", visibility: "hidden" },
        { height: `${li.offsetHeight}px`, paddingBottom: getComputedStyle(li).paddingBottom, visibility: "hidden" },
      ], timing);
    }
    const above = target ? target.bottom <= bounds.top : index < (rows[0]?.index ?? 0);
    const endY = visible ? target.top : above ? bounds.top - ghost.offsetHeight : bounds.bottom;
    const endX = target?.left ?? list?.left ?? returning.left;
    const at = (x: number, y: number) => ({ transform: `translate3d(${x - bounds.left}px, ${y - bounds.top}px, 0)` });
    const flight = ghost.animate([at(returning.left, returning.top), at(endX, endY)], timing);
    flight.onfinish = flight.oncancel = () => clip.remove();
  }, [returning, items, rows, scroller, setReturning]);
  // After starting from zero height (or a hidden list), the virtualizer can
  // stay empty until it is measured again; retry once per visible stretch.
  const recovered = useRef(false);
  useEffect(() => {
    if (rows.length > 0) { recovered.current = false; return; }
    if (!items.length || scroller.clientHeight <= 0) { recovered.current = false; return; }
    if (recovered.current) return;
    const id = requestAnimationFrame(() => { recovered.current = true; virt.measure(); });
    return () => cancelAnimationFrame(id);
  });
  return (
    <div ref={box} className="relative" style={{ height: virt.getTotalSize() }}>
      <ul ref={listRef} className="absolute inset-x-0 top-0 [&>li]:pb-0.5" style={{ transform: `translateY(${(rows[0]?.start ?? margin) - margin}px)` }}>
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
  const search = useSearch({ strict: false }) as { group?: string; project?: string };
  // The main frame pads the right edge too: drop it here so the chat sits centred between the list and the window edge.
  return (
    <div className="relative flex h-full flex-col sm:-mr-4 sm:p-4">
      <div className="relative mx-auto flex w-full min-h-0 flex-1 flex-col sm:max-w-3xl">
        <NewThread
          centered
          initialGroup={search.group}
          initialProject={search.project}
          onClearGroup={() => navigate({ to: "/threads", search: { project: search.project }, replace: true })}
          onCreated={(id) => navigate({ to: "/threads/$threadId", params: { threadId: id } })}
        />
      </div>
    </div>
  );
}

// NewThreadDraftRow shows an unsent new-thread draft above the thread list.
function NewThreadDraftRow({ draft, project, env }: { draft: NewThreadDraft; project?: Project; env: { name: string; icon?: string; os?: string } }) {
  const firstLine = draft.text.trim().split("\n")[0] || (draft.files.length > 1 ? `${draft.files.length} adjuntos` : draft.files[0]?.name || "Nuevo hilo");
  const branchLabel = draft.mode === "existing" ? (draft.existing ? draft.existing.split(/[/\\]/).pop() : "Worktree") : draft.base;
  const icons = <>
    <span className="flex shrink-0 items-center text-warning-text"><EnvIcon {...env} /></span>
    {draft.provider && <ProviderIcon driver={draft.provider} model={draft.model} compact />}
  </>;
  return (
    <li className="relative">
      <Link to="/threads" activeOptions={{ exact: true }}
        className="group flex min-w-0 flex-col gap-0.5 rounded-lg bg-warning-subtle px-3 py-2.5 transition-colors hover:bg-warning-subtle dark:hover:bg-amber-500/30">
        <span className="flex h-5 min-w-0 items-center gap-2 pr-6 text-[0.6875rem] text-warning-text">
          <ProjectIcon project={project} className="-mr-1 size-4" />
          <span className="min-w-0 flex-1 truncate text-[0.8125rem] font-medium">{project?.name ?? "Sin proyecto"}</span>
          <span className="shrink-0 font-medium text-warning-text">Borrador</span>
        </span>
        <span className="flex min-w-0 items-center gap-2">
          <span className="min-w-0 flex-1 truncate text-sm">{firstLine}</span>
          {!branchLabel && icons}
        </span>
        {branchLabel && <span className="flex h-4 min-w-0 items-center gap-2">
          <span className="min-w-0 flex-1 truncate font-mono text-[0.6875rem] text-warning-text">{branchLabel}</span>
          {icons}
        </span>}
      </Link>
      <button type="button" onClick={() => clearNewThreadDraft()} title="Descartar borrador" aria-label="Descartar borrador"
        className="absolute right-1.5 top-1.5 z-10 grid size-6 place-items-center rounded-md text-warning-text transition-colors hover:bg-amber-300/60 hover:text-amber-950 dark:hover:bg-warning-subtle dark:hover:text-amber-100">
        <Icon icon={X} className="size-3.5" />
      </button>
    </li>
  );
}

// ThreadRow is one thread of the side list; right click opens its actions.
function ThreadRow({ t, state, project, refs, env, listVisible, hasDraft, hasChildren, prefetcher }: { t: Thread; state: RollupState; project?: Project; refs: GhRef[]; env: { name: string; icon?: string; os?: string }; listVisible: boolean; hasDraft: boolean; hasChildren?: boolean; prefetcher: ThreadPrefetcher }) {
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState(t.title);
  const menu = useThreadMenu(t, { hasChildren, onRename: () => { setTitle(t.title); setEditing(true); } });
  const commitRename = () => {
    setEditing(false);
    menu.renameTo(title);
  };
  const offline = t.state_stale;
  const unread = t.unread;
  const chat = threadMode(t) === "chat";
  const icons = <>
    <ThreadRefs refs={refs} listVisible={listVisible} />
    <span className="flex shrink-0 items-center text-slate-400 dark:text-muted"><EnvIcon {...env} /></span>
    <ProviderIcon driver={t.provider} model={t.model} compact />
  </>;
  const archived = !!t.archived_at;
  // Titles stay readable at rest while still brightening on hover, focus or selection.
  const metaTone = "text-slate-500 dark:text-muted";
  const titleTone = offline ? metaTone : "text-slate-700 group-hover/row:text-inherit group-focus-visible:text-inherit group-[.active]:text-inherit dark:text-text-secondary dark:group-hover/row:text-inherit dark:group-focus-visible:text-inherit dark:group-[.active]:text-inherit";
  const body = archived ? (
    <span className="flex h-6 min-w-0 items-center gap-2">
      {chat ? <Icon icon={ChatCircle} className="size-4 shrink-0 text-slate-500 dark:text-muted" /> : <ProjectIcon project={project} className="size-4 shrink-0" />}
      <span className="min-w-0 flex-1 truncate text-sm leading-none text-slate-500 group-hover/row:text-slate-600 group-focus-visible:text-slate-600 group-[.active]:text-slate-600 dark:text-muted dark:group-hover/row:text-text-secondary dark:group-focus-visible:text-text-secondary dark:group-[.active]:text-text-secondary"><AnimatedTitle id={t.id} text={t.title || "Hilo"} /></span>
      <span className={`shrink-0 text-[0.6875rem] leading-none tabular-nums ${metaTone} transition-opacity duration-100 group-hover/row:opacity-0 group-has-[>button:focus-visible]/row:opacity-0`}>
        {ago(t.last_activity_at ?? t.created_at)}
      </span>
    </span>
  ) : <>
    {/* Project, then the state: a pending action replaces the time. */}
    <span className={`flex h-5 min-w-0 items-center gap-2 text-[0.6875rem] ${hasDraft ? "pr-6 text-warning-text" : metaTone}`}>
      {chat ? <Icon icon={ChatCircle} className="-mr-1 size-4 shrink-0" /> : <ProjectIcon project={project} className="-mr-1 size-4" />}
      <span className="flex min-w-0 flex-1 items-center gap-1.5">
        <span className="truncate text-[0.8125rem] font-medium">{chat ? "Chat" : project?.name ?? "Sin proyecto"}</span>
        {t.pinned_at && (
          <button
            type="button"
            onClick={(e) => { e.preventDefault(); e.stopPropagation(); menu.unpin(); }}
            title="Desfijar"
            aria-label="Desfijar"
            className={`group/pin grid size-4 shrink-0 cursor-pointer place-items-center rounded transition-colors ${hasDraft ? "text-warning-text hover:text-amber-950 dark:hover:text-amber-100" : "text-slate-400 hover:text-slate-700 dark:text-muted dark:hover:text-text"}`}
          >
            <Icon icon={PushPin} weight="fill" className="size-3 group-hover/pin:hidden" />
            <Icon icon={PushPinSlash} className="hidden size-3 group-hover/pin:block" />
          </button>
        )}
      </span>
      {hasDraft && <span className="shrink-0 font-medium text-warning-text">Borrador</span>}
      <span className={hasDraft ? "shrink-0" : "shrink-0 transition-opacity duration-100 group-hover/row:opacity-0 group-has-[[data-row-action]:focus-visible]/row:opacity-0"}>
        <RowState t={t} state={state} unread={unread} offline={offline} />
      </span>
    </span>
    {/* Without a branch the last line goes away and its icons join the title. */}
    <span className="flex min-w-0 items-center gap-2">
      {editing ? (
        <input
          autoFocus
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          onFocus={(e) => e.currentTarget.select()}
          onClick={(e) => { e.preventDefault(); e.stopPropagation(); }}
          onBlur={commitRename}
          onKeyDown={(e) => {
            if (e.key === "Enter") { e.preventDefault(); e.stopPropagation(); commitRename(); }
            if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); setTitle(t.title); setEditing(false); }
          }}
          className={`-mx-1.5 min-w-0 flex-1 rounded border-0 bg-black/5 px-1.5 py-0.5 text-sm outline-none ring-0 focus:outline-none focus:ring-0 dark:bg-white/10 ${unread ? "font-semibold" : ""}`}
        />
      ) : (
        <span className={`min-w-0 flex-1 truncate text-sm ${titleTone} ${unread ? "font-semibold" : ""}`}><AnimatedTitle id={t.id} text={t.title || "Hilo"} /></span>
      )}
      {!t.branch && icons}
    </span>
    {t.branch && <span className="flex h-4 min-w-0 items-center gap-2">
      <span className={`min-w-0 flex-1 truncate font-mono text-[0.6875rem] ${hasDraft ? "text-warning-text" : metaTone}`}>{t.branch}</span>
      {icons}
    </span>}
  </>;
  const cardTone = hasDraft
    ? "bg-warning-subtle group-hover/row:bg-warning-subtle [&.active]:bg-warning-subtle dark:group-hover/row:bg-amber-500/30 dark:[&.active]:bg-amber-500/35"
    : "group-hover/row:bg-slate-100 dark:group-hover/row:bg-raised/60 [&.active]:bg-slate-200 dark:[&.active]:bg-raised";
  return (
    <div data-thread-card className="group/row relative">
      {/* A thread whose node is offline stays listed but cannot be opened. */}
      {offline ? <div aria-disabled title={`${env.name} no está conectado: este hilo no se puede abrir ahora`} onContextMenu={menu.open}
        className={`flex min-w-0 cursor-not-allowed flex-col gap-0.5 rounded-lg px-3 ${archived ? "py-1.5" : "py-2.5"} opacity-50 ${hasDraft ? "bg-warning-subtle" : ""}`}>{body}</div>
      : <Link draggable={false} to="/threads/$threadId" params={{ threadId: t.id }} onContextMenu={menu.open}
        onPointerEnter={(e) => prefetcher.enter(t.id, e.pointerType)}
        onPointerLeave={() => prefetcher.leave(t.id)}
        onFocus={() => prefetcher.focus(t.id)}
        className={`group flex min-w-0 flex-col gap-0.5 rounded-lg px-3 ${archived ? "py-1.5" : "py-2.5"} ${cardTone}`}>{body}</Link>}
      {hasDraft && (
        <button type="button" onClick={() => clearThreadDraft(t.id)} title="Descartar borrador" aria-label="Descartar borrador"
          className="absolute right-1.5 top-1.5 z-10 grid size-6 place-items-center rounded-md text-warning-text transition-colors hover:bg-amber-300/60 hover:text-amber-950 dark:hover:bg-warning-subtle dark:hover:text-amber-100">
          <Icon icon={X} className="size-3.5" />
        </button>
      )}
      {!hasDraft && (
        t.archived_at ? (
          <button type="button" data-row-action onClick={menu.unarchive} title="Desarchivar" aria-label="Desarchivar"
            className="absolute right-2 top-1/2 z-10 grid size-6 -translate-y-1/2 place-items-center rounded-md text-slate-500 opacity-0 transition-opacity duration-100 hover:bg-slate-200/80 hover:text-slate-900 focus-visible:opacity-100 group-hover/row:opacity-100 dark:text-muted dark:hover:bg-surface dark:hover:text-white">
            <Icon icon={ArrowBendUpLeft} className="size-3.5" />
          </button>
        ) : (
          <div className="pointer-events-none absolute right-2 top-2 z-10 flex items-center gap-1.5 opacity-0 transition-opacity duration-100 group-hover/row:opacity-100 group-has-[[data-row-action]:focus-visible]/row:opacity-100">
            {(offline || state !== "idle" || unread) && (
              <RowState t={t} state={state} unread={unread} offline={offline} compact />
            )}
            <button type="button" data-row-action onClick={menu.archive} title={menu.deletesWorktree ? "Archivar (borra su worktree)" : "Archivar"} aria-label="Archivar"
              className="pointer-events-auto grid size-6 place-items-center rounded-md text-slate-500 hover:bg-slate-200/80 hover:text-slate-900 dark:text-muted dark:hover:bg-surface dark:hover:text-white">
              <Icon icon={Archive} className="size-3.5" />
            </button>
          </div>
        )
      )}
      {menu.menu}
    </div>
  );
}

// RowState shows what a thread needs, or how long ago it was active when it needs nothing.
function RowState({ t, state, unread, offline, compact }: { t: Thread; state: RollupState; unread: boolean; offline?: boolean; compact?: boolean }) {
  const pill = (dot: ReactNode, label: string, tone: string) => compact ? (
    <span className="inline-flex" title={label}>{dot}<span className="sr-only">{label}</span></span>
  ) : (
    <span className={`inline-flex shrink-0 items-center gap-1.5 font-medium ${tone}`}>{dot}{label}</span>
  );
  if (offline) return pill(<span className="size-2 rounded-full bg-slate-400" />, "Sin conexión", "text-slate-500 dark:text-muted");
  if (state === "attention-waiting") return pill(<span className="size-2 rounded-full bg-warning motion-safe:animate-pulse" />, "Te necesita", "text-warning-text");
  if (state === "attention-error") return pill(<span className="size-2 rounded-full bg-danger" />, "Error", "text-danger-text");
  if (state === "working") return pill(<span className="size-2.5 animate-spin rounded-full border-2 border-blue-500 border-t-transparent" />, "En curso", "text-blue-600 dark:text-blue-400");
  if (state === "waiting-subagents") return pill(<span className="size-2 rounded-full bg-blue-400 motion-safe:animate-pulse" />, "Esperando", "text-blue-600/80 dark:text-blue-400/80");
  if (unread) return pill(<span className="size-2 rounded-full bg-success" />, "Terminado", "text-success-text");
  return <span className="shrink-0 tabular-nums">{ago(t.last_activity_at ?? t.created_at)}</span>;
}
