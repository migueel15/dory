import { currentDrop, fly } from "../features/thread/drag-flight";
import { groupColor, GroupIcon, GroupMenu, useNamedGroups } from "../features/thread/named-groups";
import { compareThreadRollups,foldedCaptain,isActiveState,orderGroupRollups,rollupPriority,rollupThreads,splitCaptains,type RollupState,type ThreadRollup } from "../features/thread/thread-groups";
import { AnimatedTitle } from "../components/animated-title";
import { ContextMenu, type ContextAction } from "../components/context-menu";
import { askConfirm, askConfirmWithOption } from "../components/confirm";
import { ProjectIcon } from "../components/project-icon";
import { Archive,Trash,GitPullRequest,ArrowBendUpLeft,CaretRight,ChatCircle,Command,Compass,FolderSimplePlus,GitBranch,ListPlus,List,MagnifyingGlass,Plus,PushPin,PushPinSlash,SidebarSimple,X } from "@phosphor-icons/react";
import { Icon } from "../components/icon";
import { showToast } from "../components/notices";
import { canAssignToCaptain, formatCrewCounts, isCaptain, type CrewCounts } from "../features/thread/captain";
import { Link,Outlet,useLocation,useNavigate,useParams,useSearch } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import { useVirtualizer } from "@tanstack/react-virtual";
import { useDeferredValue,useEffect,useLayoutEffect,useMemo,useRef,useState,type CSSProperties,type MouseEvent,type ReactNode,type RefObject,type PointerEvent as ReactPointerEvent } from "react";
import { api,type Project,type Thread } from "../api/client";
import { qk } from "../api/queries/keys";
import { useMesh,useNode,useProjects } from "../api/queries/hooks";
import { needsAttention,snoozed,useThreadList } from "../api/queries/threads";
import { EnvIcon } from "../components/env-icon";
import { useCommand,useShortcuts } from "../components/shortcuts";
import { ErrorText,iconButton } from "../components/ui";
import { ToTop } from "../features/chat/follow";
import { formatChord } from "../features/composer/dictation-shortcut";
import { ProviderIcon } from "../features/composer/launch-picker";
import { KeptWorktrees } from "../features/settings/kept-worktrees";
import { useThreadMenu } from "../features/thread/thread-menu";
import { createThreadPrefetcher, type ThreadPrefetcher } from "../features/thread/thread-prefetch";
import { ThreadRefs,useThreadRefs,type GhRef } from "../features/thread/thread-refs";
import { storage,storageKeys } from "../lib/storage";
import { events,useEmitter } from "../lib/store";
import { clearNewThreadDraft,clearThreadDraft,useNewThreadDraft,useThreadDrafts,type NewThreadDraft } from "../lib/thread-drafts";
import { useProject } from "../project";
import { threadMode } from "../thread-mode";
import { NewThread } from "./home";
import { NewProject } from "./projects";

const LIST_W = 336;
const LIST_MIN = 240;
const LIST_MAX = 560;
const CHAT_MIN = 320;
const PANEL_RESERVE = 320;
const PAGE_PADDING = 40;
const clampList = (w: number, max = LIST_MAX) => Math.round(Math.min(Math.max(w, LIST_MIN), Math.max(LIST_MIN, max)));

// What the browser remembers of the desktop list: whether it is folded and its width.
export const savedListFolded = () => { try { return storage.get(storageKeys.threadsFolded) === "1"; } catch { return false; } };
export const savedListWidth = () => { try { return clampList(Number(storage.get(storageKeys.threadsWidth)) || LIST_W); } catch { return LIST_W; } };

type Drawer = { open: boolean; setOpen: (open: boolean) => void; progress: number | null; panel: RefObject<HTMLElement | null> };

// Threads is the section of home and the open thread; the list belongs to the layout.
export function Threads() {
  return (
    // On phones the thread reaches the edges of the screen, over the padding of the page:
    // the box goes up to the physical top, so its clip lets the chat pass behind the clock.
    // The views inside follow the keyboard, each in its own way.
    <div className="relative flex h-[calc(100dvh_-_var(--page-chrome)_-_var(--tabbar))] min-h-0 max-sm:-mt-[calc(0.75rem_+_var(--safe-top))] max-sm:h-[calc(100dvh_-_var(--page-chrome)_-_var(--tabbar)_+_0.75rem_+_var(--safe-top))] max-sm:overflow-clip max-sm:pt-[calc(0.75rem_+_var(--safe-top))] max-sm:[overflow-clip-margin:0.5rem]">
      {/* The view starts at the edge of the page, without its left padding. */}
      <section className="relative flex min-h-0 min-w-0 flex-1 flex-col sm:-ml-4"><Outlet /></section>
    </div>
  );
}

// ThreadList is the sidebar of the layout: top and bottom stay fixed, and nav
// scrolls away with the threads. On desktop it folds to a rail with only those
// three; on phones the same sidebar is a drawer over the page.
export function ThreadList({ drawer, folded = false, onFold, brand, top, nav, bottom }: { drawer?: Drawer; folded?: boolean; onFold?: (folded: boolean) => void; brand?: ReactNode; top?: ReactNode; nav?: ReactNode; bottom?: ReactNode }) {
  const { threadId } = useParams({ strict: false }) as { threadId?: string };
  const isNewThreadRoute = useLocation({ select: (l) => /^\/threads\/?$/.test(l.pathname) });
  const project = useProject();
  const [workingOpen, setWorkingOpen] = useState(true);
  const [regularOpen, setRegularOpen] = useState(true);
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
  const ownAside = useRef<HTMLElement>(null);
  const aside = drawer?.panel ?? ownAside;
  // Room for the list and the page beside it, without the page's own padding.
  const [room, setRoom] = useState(0);
  useLayoutEffect(() => {
    const el = aside.current, parent = el?.parentElement;
    if (!el || !parent) return;
    const update = () => setRoom(parent.getBoundingClientRect().right - el.getBoundingClientRect().left - PAGE_PADDING);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(parent);
    return () => observer.disconnect();
  }, [aside]);
  const [addingProject, setAddingProject] = useState(false);
  const listShown = drawer ? drawer.open : !folded;
  // Folding hides the threads, which takes the sidebar back to the top: unfolding returns to where it was.
  const savedScroll = useRef(0);
  const setShown = (v: boolean) => {
    if (drawer) { drawer.setOpen(v); return; }
    if (!v && !folded) savedScroll.current = listScroller?.scrollTop ?? 0;
    onFold?.(!v);
  };
  useLayoutEffect(() => {
    if (!folded && listScroller) listScroller.scrollTop = savedScroll.current;
  }, [folded, listScroller]);
  const shortcuts = useShortcuts();
  const toggleList = () => setShown(!listShown);
  const listLabel = listShown ? "Ocultar barra lateral" : "Mostrar barra lateral";
  useEmitter(events.toggleThreadList, toggleList);
  useCommand("thread-list", toggleList);
  // The list width is dragged from its right edge and kept per browser; the
  // effective width is limited to leave room for the chat and the side panel.
  const [listWidth, setListWidth] = useState(savedListWidth);
  const listMax = room > 0 ? Math.min(LIST_MAX, room - CHAT_MIN) : LIST_MAX;
  const listMaxWithPanel = room > 0 ? Math.min(LIST_MAX, room - CHAT_MIN - PANEL_RESERVE) : LIST_MAX;
  const effectiveListWidth = clampList(listWidth, listMax);
  const effectiveListWidthWithPanel = clampList(listWidth, listMaxWithPanel);
  const [dragging, setDragging] = useState(false);
  const saveWidth = (w: number) => { setListWidth(w); try { storage.set(storageKeys.threadsWidth, String(w)); } catch { /* per-browser only */ } };
  const startDrag = (e: ReactPointerEvent) => {
    e.preventDefault();
    const x0 = e.clientX;
    const panelOpen = window.matchMedia("(min-width: 1024px)").matches && !!aside.current?.closest("[data-side-panel-open]");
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
  // Each thread shows the name of its project.
  const projects = useProjects({ staleTime: 60_000 });
  // One lookup per project instead of a scan per thread.
  const projectsByID = useMemo(() => new Map((projects.data ?? []).map((p) => [p.id, p])), [projects.data]);
  const projectOf = (id: string | null) => (id ? projectsByID.get(id) : undefined);
  const sections = useMemo(() => {
    const byRecency = (a: Thread, b: Thread) =>
      (b.pinned_at ? 1 : 0) - (a.pinned_at ? 1 : 0) || (b.last_activity_at ?? b.created_at).localeCompare(a.last_activity_at ?? a.created_at);

    const lookup = new Map<string, Thread>();
    for (const t of archivedThreads.data ?? []) lookup.set(t.id, t);
    for (const t of threads.data ?? []) lookup.set(t.id, t);
    const matches = (t: Thread) => !project || t.project_id === project;
    const allActive = (threads.data ?? []).filter(t => !t.archived_at && !t.settled_at && !snoozed(t));
    const rollups = rollupThreads(allActive, lookup, needsAttention);

    const active: ThreadRollup[] = [];
    for (const item of rollups.values()) {
      if (!matches(item.thread)) continue;
      active.push(item);
    }

    active.sort((a, b) => compareThreadRollups(a, b, { drafts, currentThreadId: threadId }));

    const archived: ThreadRollup[] = (archivedThreads.data ?? [])
      .filter((t) => !t.parent_id && !t.captain_id && !!t.archived_at && matches(t))
      .sort(byRecency)
      .map((thread) => ({ thread, state: "idle", hasActiveChildren: false }));

    return { active, archived };
  }, [threads.data, archivedThreads.data, project, drafts, threadId]);
  const named = useNamedGroups(
    ids => {
      if (!threadId) return;
      const current = [...(threads.data ?? []), ...(archivedThreads.data ?? [])].find(t => t.id === threadId);
      if (ids.includes(current?.parent_id || threadId)) void navigate({ to: "/threads" });
    },
    (groupId, projectId) => {
      drawer?.setOpen(false);
      void navigate({ to: "/threads", search: { group: groupId, project: projectId } });
    },
  );
  const threadCard = (item: ThreadRollup) => {
    const t = item.thread;
    return <ThreadRow t={t} state={item.state} hasChildren={item.hasActiveChildren} crewCounts={item.crewCounts} project={projectOf(t.project_id)}
      refs={refsOf(t.id, t.task_id)} env={envOf(t.node_id)} listVisible={listShown}
      hasDraft={t.id !== threadId && drafts.has(t.id) && !t.archived_at} prefetcher={prefetcher} />;
  };
  const renderItem = (item: ThreadRollup, measure?: (el: HTMLElement | null) => void, index?: number, row?: ReturnType<typeof named.previewGroup>["rows"][number], foldedRow?: string) => {
    const t = item.thread;
    // Keep the native drag source mounted as its measured height closes.
    const collapseSource = index !== undefined && named.source === t.id;
    const body = threadCard(item);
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
                <path ref={drawGroupBranch} pathLength="1" d="M.5 10.5 Q.5 18.5 8.5 18.5 H14" />
              </svg>
            </span>}
            <div draggable className="group-member" style={row.style}>{body}</div>
          </>
        ) : <>{named.indicator(t.id)}<div draggable={!t.archived_at} data-pair-body>{body}</div></>}
      </li>
    );
  };
  const looseArchived = sections.archived.filter(item => !named.archivedIDs.has(item.thread.id));
  const cur = threads.data?.find(t => t.id === threadId);
  const selectedRoot = cur?.parent_id || cur?.captain_id || threadId;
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
  const { captains, rest } = splitCaptains(sections.active);
  const activeByID = new Map(rest.map(item => [item.thread.id, item]));
  const ungrouped = rest.filter(item => !named.membership.has(item.thread.id));
  const groupIds = useMemo(() => named.groups.map(g => g.id), [named.groups]);
  useListReorderAnimation(named.groupList, listScroller, groupIds, project ?? "", Boolean(named.moving || named.source), "threadGroup");
  const hasAnyActive = showNewThreadDraft || sections.active.length > 0;
  // The drawer has its own width.
  const sizes: CSSProperties & Record<`--${string}`, string> = drawer ? { "--list-w": "100%", transform: `translateX(${((drawer.progress ?? Number(drawer.open)) - 1) * 100}%)` }
    : { "--list-w": `${effectiveListWidth}px`, "--list-w-panel": `${effectiveListWidthWithPanel}px` };
  const ease = "duration-[260ms] ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none";
  const width = "w-[var(--list-w)] lg:group-data-[side-panel-open]/threads:w-[var(--list-w-panel)]";
  return (
    <>
      {drawer && <div aria-hidden="true" onClick={() => drawer.setOpen(false)} style={{ opacity: drawer.progress ?? Number(drawer.open) }}
        className={`fixed inset-0 z-50 touch-none bg-black/50 ${drawer.open ? "" : "pointer-events-none"} ${drawer.progress !== null ? "" : `transition-opacity ${ease}`}`} />}
      <aside ref={aside} data-keyboard={drawer ? "panel" : undefined} aria-label="Barra lateral" inert={drawer && !listShown ? true : undefined}
        onClick={(e) => { if ((e.target as HTMLElement).closest("a")) drawer?.setOpen(false); }}
        style={sizes}
        className={`sidebar-tones flex min-h-0 shrink-0 flex-col overflow-hidden ${drawer
          ? `fixed inset-0 z-50 safe-area bg-white dark:bg-surface ${drawer.progress !== null ? "" : `transition-transform ${ease}`}`
          : `relative ${dragging ? "" : `transition-[width] ${ease}`} ${folded ? "w-14" : width}`}`}>
        {/* The top follows the width of the sidebar as it slides; the list and the bottom take their final width at once. */}
        {/* Folded, the toggle takes the place of the brand. */}
        <div className={`absolute left-2 right-24 top-3 flex h-10 items-center motion-reduce:transition-none ${folded ? "invisible opacity-0" : "transition-opacity delay-100 duration-150"}`}>{brand}</div>
        <button type="button" onClick={() => events.commandsOpen.emit()} aria-label="Buscar" title={`Buscar (${formatChord(shortcuts("palette"))})`}
          className={`absolute right-12 top-3 grid size-10 place-items-center rounded-lg text-slate-500 hover:bg-slate-200/70 hover:text-slate-900 motion-reduce:transition-none dark:text-muted dark:hover:bg-raised dark:hover:text-text ${folded ? "invisible opacity-0" : "transition-opacity delay-100 duration-150"}`}>
          <Icon icon={drawer ? MagnifyingGlass : Command} className="size-6" aria-hidden="true" />
        </button>
        {/* Pinned to the right edge of the sidebar, so it slides with it. Folded, amber tells a development node apart. */}
        {!drawer && <button type="button" onClick={toggleList} aria-label={listLabel} title={listLabel} aria-pressed={listShown}
          className={`absolute right-2 top-3 grid size-10 place-items-center rounded-lg hover:bg-slate-200/70 dark:hover:bg-raised ${import.meta.env.DEV && folded ? "text-warning-text" : "text-slate-500 hover:text-slate-900 dark:text-muted dark:hover:text-text"}`}>
          <Icon icon={SidebarSimple} className="size-6" aria-hidden="true" />
        </button>}
        {/* On phones it fills the screen: the same icon that opens it closes it, besides a swipe. */}
        {drawer && <button type="button" onClick={() => drawer.setOpen(false)} aria-label="Ocultar barra lateral" title="Ocultar barra lateral"
          className="absolute right-2 top-3 grid size-10 place-items-center rounded-lg text-slate-500 active:bg-slate-200/70 dark:text-muted dark:active:bg-raised">
          <Icon icon={List} className="size-6" aria-hidden="true" />
        </button>}
        {top}
        {/* The sections and the threads share one scroll. */}
        {listShown && <ToTop scroller={listScroller} />}
        <div {...named.drag} ref={setListScroller} className="no-scrollbar min-h-0 w-full flex-1 overflow-y-auto overflow-x-hidden overscroll-contain [overflow-anchor:none]">
        <div aria-hidden="true" className="scroll-fade-top pointer-events-none sticky top-0 z-20 -mb-10 h-10 bg-gradient-to-b from-white to-transparent dark:from-surface" />
        {nav}
        <div inert={!listShown ? true : undefined}
          className={`contrast-aaa border-t border-slate-200 dark:border-border ${width} ${folded ? "invisible h-0 overflow-hidden opacity-0" : "transition-opacity duration-200 motion-reduce:transition-none"}`}>
        {/* One box for all that goes before the threads, so the virtual list notices when its height changes. */}
        <div>
        {captains.length > 0 && <CaptainSection members={captains} selectedID={selectedRoot} refsOf={refsOf} card={threadCard} />}
        <div className="flex items-center gap-0.5 py-1.5 pl-4 pr-2">
          <h2 className="min-w-0 flex-1 truncate text-sm font-semibold">Hilos</h2>
          <button type="button" onClick={named.newGroup} title="Nuevo grupo" aria-label="Nuevo grupo" className={iconButton}><Icon icon={ListPlus} className="size-4" /></button>
          <button type="button" onClick={() => setAddingProject(true)} title="Nuevo proyecto" aria-label="Nuevo proyecto" className={iconButton}><Icon icon={FolderSimplePlus} className="size-4" /></button>
          <Link to="/threads" title="Nuevo hilo" aria-label="Nuevo hilo" activeOptions={{ exact: true }} className={`${iconButton} hover:bg-slate-100 hover:text-slate-900 dark:hover:bg-raised dark:hover:text-white`}><Icon icon={Plus} className="size-4" /></Link>
        </div>
        <ErrorText error={named.error} />
        <KeptWorktrees />
        </div>
        <div className="p-1">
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
                    filterKey={project ?? ""} dragActive={Boolean(named.moving || named.source)}>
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
              filterKey={project ?? ""} dragActive={Boolean(named.moving || named.source)}
              row={(item, measure, index) => renderItem(item, measure, index)} />
          )}
          </GroupMenu.Provider>
          {threads.isSuccess && !hasAnyActive && <p className="p-3 text-sm text-slate-500 dark:text-muted">No hay hilos activos.</p>}
          <ThreadSection title="Archivados"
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
              {looseArchived.length > 0 && listScroller && (
                <VirtualThreads returning={null} setReturning={named.setReturning} items={looseArchived} scroller={listScroller}
                  filterKey={project ?? ""} dragActive={false}
                  row={(item, measure, index) => renderItem(item, measure, index)} />
              )}
              {archivedThreads.isSuccess && sections.archived.length === 0 && <p className="px-2 py-2 text-xs text-slate-500 dark:text-muted">No hay hilos archivados.</p>}
            </div>
          </ThreadSection>
        </div>
        </div>
        </div>
        {bottom && <div className={`shrink-0 ${width}`}>{bottom}</div>}
      </aside>
      {!drawer && !folded && <div role="separator" aria-orientation="vertical" aria-label="Redimensionar lista de hilos" onPointerDown={startDrag} onDoubleClick={() => saveWidth(LIST_W)}
        className="group relative z-20 -mx-1 my-4 flex w-2 shrink-0 cursor-col-resize justify-center">
        <span className="h-full w-0.5 bg-transparent transition-colors group-hover:bg-slate-400/80 dark:group-hover:bg-border-strong" />
      </div>}
      {addingProject && <NewProject onClose={() => setAddingProject(false)} />}
      {named.editor}
      {sectionMenu && <ContextMenu x={sectionMenu.x} y={sectionMenu.y} label={sectionMenu.label} actions={sectionMenu.actions} onClose={() => setSectionMenu(null)} />}
    </>
  );
}

// CaptainSection heads the list with every captain, pinned or not. Folded, the
// cards stack like those of a folded group. It takes no part in dragging: its
// rows and heading carry none of the attributes a drag looks for.
function CaptainSection({ members, selectedID, refsOf, card }: {
  members: ThreadRollup[]; selectedID?: string; refsOf: ReturnType<typeof useThreadRefs>; card: (item: ThreadRollup) => ReactNode;
}) {
  const [open, setOpen] = useState(() => { try { return storage.get(storageKeys.captainsFolded) !== "1"; } catch { return true; } });
  const toggle = (e: MouseEvent) => {
    e.preventDefault();
    setOpen(!open);
    try { storage.set(storageKeys.captainsFolded, open ? "1" : "0"); } catch { /* per-browser only */ }
  };
  const shownID = foldedCaptain(members, selectedID);
  const depth = open || members.length < 2 ? undefined : Math.min(members.length - 1, 2);
  return (
    <div data-captain-section className="border-b border-slate-200 px-1 pb-1 dark:border-border">
      {/* Always open for the browser: folding leaves one card in view. */}
      <details open data-stack={depth}>
        <summary aria-expanded={open} onClick={toggle} className="flex h-9 cursor-pointer list-none items-center gap-2 rounded-lg py-2 pl-3 pr-2 text-sm font-semibold">
          <Icon icon={Compass} className="size-4 shrink-0 text-accent-mark" />
          <span className="min-w-0 truncate">Capitanes</span>
          <Icon icon={CaretRight} className={`size-3 shrink-0 text-slate-500 transition-transform duration-150 dark:text-muted ${open ? "rotate-90" : ""}`} />
          <span className="flex-1" />
          <GroupSummary members={members} collapsed={!open} count={members.length} refsOf={refsOf} />
        </summary>
        <ul className="thread-group-rows [&>li]:pb-0.5">
          {members.map(item => {
            const shown = item.thread.id === shownID;
            return <li key={item.thread.id} inert={!open && !shown ? true : undefined} data-current-row={shown || undefined}
              data-thread-title={item.thread.title || "Sin título"} className="relative">
              <div className="group-member">{card(item)}</div>
            </li>;
          })}
        </ul>
      </details>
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

// Where the curved branch leaves the line of a group, from the top of its row. It
// points at the first line of the card, so it follows the padding of the card.
const BRANCH_TOP = 11;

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
        const currentEnd = current ? current.offsetTop + BRANCH_TOP : BRANCH_TOP;
        let visibleLast: HTMLElement | null = null;
        for (let i = rows.length - 1; i >= 0; i--) {
          if (rows[i].offsetHeight > 0) { visibleLast = rows[i]; break; }
        }
        let end = currentEnd;
        if (visibleLast && visibleLast !== current) {
          const h = visibleLast.offsetHeight;
          const target = visibleLast.offsetTop + BRANCH_TOP;
          end = h >= BRANCH_TOP ? target : currentEnd + (target - currentEnd) * (h / BRANCH_TOP);
        }
        list.style.setProperty("--line-height", `${Math.max(0, end)}px`);
        return;
      }
      const row = list.children.item(last) as HTMLElement | null;
      const end = row ? row.offsetTop + shift + BRANCH_TOP : 0;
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

function ThreadSection({ title, list = true, onContextMenu, children }: {
  title: string;
  list?: boolean;
  onContextMenu?: (e: MouseEvent) => void;
  children: ReactNode;
}) {
  // The caret turns on click; a long list mounts right after, without holding
  // it. The state lives here so a click does not render the whole sidebar.
  const [open, setOpen] = useState(false);
  const shown = useDeferredValue(open);
  return (
    <section className="mt-3 first:mt-0">
      <button type="button" onClick={() => setOpen(!open)} onContextMenu={onContextMenu} aria-expanded={open}
        className="flex w-full cursor-pointer items-center gap-1 px-2 py-1.5 text-left text-xs font-medium text-slate-500 transition-colors hover:text-slate-700 dark:text-muted dark:hover:text-text">
        <span>{title}</span>
        <Icon icon={CaretRight} className={`size-3 shrink-0 transition-transform duration-150 ${open ? "rotate-90" : ""}`} />
      </button>
      {shown && (list ? <ul className="space-y-0.5">{children}</ul> : children)}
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
  const seenDrop = useRef<ReturnType<typeof currentDrop>>(null);

  useLayoutEffect(() => {
    const list = listRef.current;
    if (!list || !scroller) return;
    // After a drag, rows go on from where its preview left them, and the card
    // that was dragged flies on its own from the hand (drag-flight.ts).
    const drop = !disabled && currentDrop() !== seenDrop.current ? currentDrop() : null;
    if (drop) seenDrop.current = drop;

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

    if (!orderChanged && !(drop && prev)) {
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
        if (drop && (id === drop.id || !drop.tops.has(id))) continue;
        const newVis = isVisible(pos.top, pos.height);
        const oldPos = drop ? { top: drop.tops.get(id)! - scroller.getBoundingClientRect().top + viewTop, height: pos.height } : prev.positions.get(id);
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
    // What goes before the list, at every level between it and the scroller.
    for (let el: Element | null = b; el && el !== s; el = el.parentElement) {
      for (let sibling = el.previousElementSibling; sibling; sibling = sibling.previousElementSibling) observer.observe(sibling);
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
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) { returning.ghost.remove(); return; }
    const li = box.current?.querySelector<HTMLElement>(`[data-index="${index}"]`);
    const card = li?.querySelector<HTMLElement>("[data-thread-card]");
    const bounds = scroller.getBoundingClientRect();
    const list = box.current?.getBoundingClientRect();
    const target = card?.getBoundingClientRect();
    const visible = target && target.bottom > bounds.top && target.top < bounds.bottom;
    const above = index < (rows[0]?.index ?? 0);
    fly(returning.ghost, target ?? new DOMRect(list?.left ?? bounds.left, above ? bounds.top : bounds.bottom, list?.width ?? bounds.width, 0), bounds, null);
    const timing = { duration: 240, easing: "cubic-bezier(0.2, 0, 0, 1)" };
    if (visible && li) {
      li.animate([
        { height: "0px", paddingBottom: "0px", visibility: "hidden" },
        { height: `${li.offsetHeight}px`, paddingBottom: getComputedStyle(li).paddingBottom, visibility: "hidden" },
      ], timing);
    }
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
    <div className="keyboard-follow relative flex h-full flex-col sm:-mr-4 sm:p-4">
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

// BranchName is the branch in the last line of a card. Its icon is centred under
// the one of the project, so both names start at the same point.
function BranchName({ name, className }: { name: string; className: string }) {
  return (
    <span className={`flex min-w-0 flex-1 items-center gap-1 text-xs ${className}`}>
      <span className="grid size-4 shrink-0 place-items-center"><Icon icon={GitBranch} className="size-3.5" aria-hidden="true" /></span>
      <span className="min-w-0 truncate">{name}</span>
    </span>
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
    <li data-draft-card className="relative">
      <Link to="/threads" activeOptions={{ exact: true }}
        className="group flex min-w-0 flex-col gap-0.5 rounded-lg bg-warning-subtle px-3 py-1.5 transition-colors hover:bg-warning-subtle dark:hover:bg-warning/15">
        <span className="flex h-5 min-w-0 items-center gap-2 pr-6 text-xs text-warning-text">
          <ProjectIcon project={project} className="-mr-1 size-4" />
          <span className="min-w-0 flex-1 truncate">{project?.name ?? "Sin proyecto"}</span>
          <span className="shrink-0 font-medium text-warning-text">Borrador</span>
        </span>
        <span className="flex min-w-0 items-center gap-2">
          <span className="min-w-0 flex-1 truncate text-sm font-medium">{firstLine}</span>
          {!branchLabel && icons}
        </span>
        {branchLabel && <span className="flex h-4 min-w-0 items-center gap-2">
          <BranchName name={branchLabel} className="text-warning-text" />
          {icons}
        </span>}
      </Link>
      <button type="button" onClick={() => clearNewThreadDraft()} title="Descartar borrador" aria-label="Descartar borrador"
        className="absolute right-1.5 top-1 z-10 grid size-6 place-items-center rounded-md text-warning-text transition-colors hover:bg-warning/25 hover:text-warning-text dark:hover:bg-warning-subtle">
        <Icon icon={X} className="size-3.5" />
      </button>
    </li>
  );
}

// ThreadRow is one thread of the side list; right click opens its actions.
function ThreadRow({ t, state, project, refs, env, listVisible, hasDraft, hasChildren, crewCounts, prefetcher }: { t: Thread; state: RollupState; project?: Project; refs: GhRef[]; env: { name: string; icon?: string; os?: string }; listVisible: boolean; hasDraft: boolean; hasChildren?: boolean; crewCounts?: CrewCounts; prefetcher: ThreadPrefetcher }) {
  const qc = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState(t.title);
  const [dragOverCaptain, setDragOverCaptain] = useState(false);
  const captain = isCaptain(t);
  const menu = useThreadMenu(t, { hasChildren, onRename: () => { setTitle(t.title); setEditing(true); } });
  const commitRename = () => {
    setEditing(false);
    menu.renameTo(title);
  };
  const onCaptainDragOver = (e: React.DragEvent) => {
    if (!captain || t.archived_at) return;
    const src = e.dataTransfer.getData("text/x-dory-thread") || e.dataTransfer.getData("text/plain");
    if (src && src === t.id) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    if (!dragOverCaptain) setDragOverCaptain(true);
  };
  const onCaptainDragLeave = (e: React.DragEvent) => {
    if (!captain) return;
    if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
    setDragOverCaptain(false);
  };
  const onCaptainDrop = async (e: React.DragEvent) => {
    if (!captain || t.archived_at) return;
    setDragOverCaptain(false);
    const sourceId = e.dataTransfer.getData("text/x-dory-thread") || e.dataTransfer.getData("text/plain");
    if (!sourceId || sourceId === t.id) return;
    const all = qc.getQueryData<Thread[]>(qk.threads("all")) ?? qc.getQueryData<Thread[]>(qk.threads()) ?? [];
    const source = all.find((x) => x.id === sourceId);
    if (!source || !canAssignToCaptain(source)) return;
    e.preventDefault();
    e.stopPropagation();
    try {
      await api.threadAction(sourceId, { action: "assign_captain", captain_id: t.id });
      void qc.invalidateQueries({ queryKey: qk.threads() });
      void qc.invalidateQueries({ queryKey: qk.threadCaptain(t.id) });
      showToast({ title: "Hilo movido al capitán" });
    } catch {
      // handled by toast or error state
    }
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
  // Titles rest a step below full brightness and light up on hover and in the open
  // thread. Every text keeps 7:1 over its card: see contrast-aaa in index.css.
  const metaTone = "text-slate-500 dark:text-muted";
  const titleTone = offline ? metaTone : "text-slate-700 group-hover/row:text-slate-900 group-focus-visible:text-slate-900 group-[.active]:text-slate-900 dark:text-text/90 dark:group-hover/row:text-text dark:group-focus-visible:text-text dark:group-[.active]:text-white";
  const body = archived ? (
    <span className="flex h-6 min-w-0 items-center gap-2">
      {chat ? <Icon icon={ChatCircle} className="size-4 shrink-0 text-slate-500 dark:text-muted" /> : <ProjectIcon project={project} className="size-4 shrink-0" />}
      <span className="min-w-0 flex-1 truncate text-sm leading-none text-slate-500 group-hover/row:text-slate-700 group-focus-visible:text-slate-700 group-[.active]:text-slate-900 dark:text-muted dark:group-hover/row:text-text dark:group-focus-visible:text-text dark:group-[.active]:text-white"><AnimatedTitle id={t.id} text={t.title || "Hilo"} /></span>
      <span className={`shrink-0 text-xs leading-none tabular-nums ${metaTone} transition-opacity duration-100 group-hover/row:opacity-0 group-has-[>button:focus-visible]/row:opacity-0`}>
        {ago(t.last_activity_at ?? t.created_at)}
      </span>
    </span>
  ) : <>
    {/* Project, then the state: a pending action replaces the time. */}
    <span className={`flex h-5 min-w-0 items-center gap-2 text-xs ${hasDraft ? "pr-6 text-warning-text" : metaTone}`}>
      {chat ? <Icon icon={ChatCircle} className="-mr-1 size-4 shrink-0" /> : <ProjectIcon project={project} className="-mr-1 size-4" />}
      <span className="flex min-w-0 flex-1 items-center gap-1.5">
        <span className="truncate">{chat ? "Chat" : project?.name ?? "Sin proyecto"}</span>
        {t.pinned_at && (
          <button
            type="button"
            onClick={(e) => { e.preventDefault(); e.stopPropagation(); menu.unpin(); }}
            title="Desfijar"
            aria-label="Desfijar"
            className={`group/pin grid size-4 shrink-0 cursor-pointer place-items-center rounded transition-colors ${hasDraft ? "text-warning-text hover:text-warning-text" : "text-slate-400 hover:text-slate-700 dark:text-muted dark:hover:text-text"}`}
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
          className={`-mx-1.5 min-w-0 flex-1 rounded border-0 bg-black/5 px-1.5 py-0.5 text-sm outline-none ring-0 focus:outline-none focus:ring-0 dark:bg-white/10 ${unread ? "font-semibold" : "font-medium"}`}
        />
      ) : (
        <span className={`flex min-w-0 flex-1 items-center gap-1.5 text-sm ${titleTone} ${unread ? "font-semibold" : "font-medium"}`}>
          {captain && <Icon icon={Compass} className="size-3.5 shrink-0 text-accent-mark" />}
          <span className="min-w-0 truncate"><AnimatedTitle id={t.id} text={t.title || "Hilo"} /></span>
        </span>
      )}
      {!t.branch && icons}
    </span>
    {captain && (
      <span className="truncate text-xs leading-tight text-slate-500 tabular-nums dark:text-muted">
        {t.captain_status || (crewCounts ? formatCrewCounts(crewCounts) : "Capitán")}
      </span>
    )}
    {t.branch && <span className="flex h-4 min-w-0 items-center gap-2">
      <BranchName name={t.branch} className={hasDraft ? "text-warning-text" : metaTone} />
      {icons}
    </span>}
  </>;
  const cardTone = dragOverCaptain
    ? "ring-1 ring-accent-mark bg-accent-subtle/40"
    : hasDraft
    ? "bg-warning-subtle group-hover/row:bg-warning-subtle [&.active]:bg-warning-subtle dark:group-hover/row:bg-warning/15 dark:[&.active]:bg-warning/15"
    : "group-hover/row:bg-slate-100 dark:group-hover/row:bg-raised [&.active]:bg-slate-200 dark:[&.active]:bg-hover";
  return (
    <div data-thread-card data-draft-card={hasDraft || undefined}
      onDragOver={captain ? onCaptainDragOver : undefined}
      onDragLeave={captain ? onCaptainDragLeave : undefined}
      onDrop={captain ? (e) => void onCaptainDrop(e) : undefined}
      className="group/row relative">
      {/* A thread whose node is offline stays listed but cannot be opened. */}
      {offline ? <div aria-disabled title={`${env.name} no está conectado: este hilo no se puede abrir ahora`} onContextMenu={menu.open}
        className={`flex min-w-0 cursor-not-allowed flex-col gap-0.5 rounded-lg px-3 py-1.5 opacity-50 ${hasDraft ? "bg-warning-subtle" : ""}`}>{body}</div>
      : <Link draggable={false} to="/threads/$threadId" params={{ threadId: t.id }} onContextMenu={menu.open}
        onPointerEnter={(e) => prefetcher.enter(t.id, e.pointerType)}
        onPointerLeave={() => prefetcher.leave(t.id)}
        onFocus={() => prefetcher.focus(t.id)}
        className={`group flex min-w-0 flex-col gap-0.5 rounded-lg px-3 py-1.5 ${cardTone}`}>{body}</Link>}
      {hasDraft && (
        <button type="button" onClick={() => clearThreadDraft(t.id)} title="Descartar borrador" aria-label="Descartar borrador"
          className="absolute right-1.5 top-1 z-10 grid size-6 place-items-center rounded-md text-warning-text transition-colors hover:bg-warning/25 hover:text-warning-text dark:hover:bg-warning-subtle">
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
          <div className="pointer-events-none absolute right-2 top-1 z-10 flex items-center gap-1.5 opacity-0 transition-opacity duration-100 group-hover/row:opacity-100 group-has-[[data-row-action]:focus-visible]/row:opacity-100">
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
  if (offline) return pill(<span className="size-2 rounded-full bg-slate-400 dark:bg-muted" />, "Sin conexión", "text-slate-500 dark:text-muted");
  if (state === "attention-waiting") return pill(<span className="size-2 rounded-full bg-warning motion-safe:animate-pulse" />, "Te necesita", "text-warning-text");
  if (state === "attention-error") return pill(<span className="size-2 rounded-full bg-danger" />, "Error", "text-danger-text");
  if (state === "working") return pill(<span className="size-2.5 animate-spin rounded-full border-2 border-info border-t-transparent" />, "En curso", "text-info-text");
  if (state === "waiting-subagents") return pill(<span className="size-2 rounded-full bg-info motion-safe:animate-pulse" />, "Esperando", "text-info-text");
  if (unread) return pill(<span className="size-2 rounded-full bg-success" />, "Terminado", "text-success-text");
  return <span className="shrink-0 tabular-nums">{ago(t.last_activity_at ?? t.created_at)}</span>;
}
