import { AnimatedTitle } from "../../components/animated-title";
import { useAnchor } from "../../lib/anchor";
import { showToast } from "../../components/notices";
import { ProjectIcon } from "../../components/project-icon";
import { ArrowBendLeftUp,CaretDown,ChatCircle,Circle,CircleNotch,ClockCounterClockwise,GitDiff,Info,Kanban,SidebarSimple,WarningCircle,XCircle } from "@phosphor-icons/react";
import { Icon } from "../../components/icon";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate,useParams } from "@tanstack/react-router";
import { Suspense,lazy,useCallback,useEffect,useLayoutEffect,useMemo,useRef,useState,type RefObject ,useReducer} from "react";
import { ApiError, type Message } from "../../api/client";
import { useThreadLive } from "../../api/live";
import { useNodeProviders,useProjects,useThreadView } from "../../api/queries/hooks";
import { api } from "../../api/client";
import { qk } from "../../api/queries/keys";
import { useAdoptSession,useExternalSession,useThreadAction,useThreadCaptain,useThreadDiff,useThreadSummary } from "../../api/queries/threads";
import { ContextMenu,type ContextAction } from "../../components/context-menu";
import { useCommand } from "../../components/shortcuts";
import { Badge,Button,ErrorText,menuInset,uuid } from "../../components/ui";
import { setDiffBase,useDiffBase } from "../../lib/diff-base";
import { discardEmptySide,openSide,takeSideFocus,useOpenConversation } from "../../lib/side-chats";
import { addDraftQuote,removeDraftQuotes,useDraftQuotes } from "../../lib/draft-quotes";
import { storage,storageKeys } from "../../lib/storage";
import { useSwipeDrawer } from "../../lib/swipe";
import { useMobile, usePanelCovers } from "../../lib/use-mobile";
import { useSettled } from "../../lib/use-settled";
import { events } from "../../lib/store";
import { hasWindowClose } from "../../lib/window-close";
import { modeFeatures,threadMode } from "../../thread-mode";
import { turnDiff } from "../../lib/turn-changes";
import { TaskDetail } from "../board/task-detail";
import { Messages } from "../chat/chat";
import { ToEnd,useFollow } from "../chat/follow";
import { ThreadIndex } from "../chat/thread-index-rail";
import { useMessageDetail } from "../chat/message-detail";
import { ModelChangeDivider } from "../chat/model-change";
import { QuoteSelection, type ArtifactQuoteRef, type CodeRef } from "../chat/quote-selection";
import { changeTurns } from "../chat/steps";
import { ParentBreadcrumb,ParentLink } from "../chat/subagents";
import { setTurnFilter,turnFiles,useTurnFilter } from "../chat/turn-changes";
import { Composer } from "../composer/composer";
import { ProviderIcon } from "../composer/launch-picker";
import { Chip } from "../composer/model-picker";
import { Queue } from "../composer/queue";
import { UsageLimitRecovery } from "./usage-limit-recovery";
import { SyncFailedRecovery } from "./sync-failed-recovery";
import { type Suggestion } from "../github/diff-parts";
import { Diff } from "../github/github-diff";
import { BrowserPanel } from "./browser-panel";
import { ReferencePreview } from "./reference-preview";
import { takeReference,type FileReference } from "./open-reference";
import { RefOpeners } from "./ref-openers";
import { FilesPanel } from "../files/files-panel";
import { terminalApi } from "../../lib/terminal/client";
import { FloatingBrowser } from "./floating-browser";
import { DevicePanel,FloatingWindow } from "./device-panel";
import { SideChat,SideTabLabel } from "./side-chat";
import { useArtifactTabs } from "../artifacts/use-artifact-tabs";
import { PANEL_MOVE_MS,artifactOf } from "./panel-state";
import type { PanelTabs } from "./panel-switcher";
import { SidePanel,SidePanelToggle,kindOf,showPanelTab,showSideTab,useSidePanel,type SidePanelState } from "./side-panel";
import { filterCaptainMessages,isCaptain } from "./captain";
import { CaptainPill } from "./captain-pill";
import { CaptainCrewPanel } from "./captain-crew-panel";
import { CaptainRequests } from "./captain-requests";
import { CaptainWorkerBar } from "./captain-bars";
import { ThreadInfo,headerButton,headerCardHeight } from "./thread-info";
import { headerCards } from "./header-cards";
import { useThreadMenu } from "./thread-menu";

// tiptap and xterm load only when a plan or a terminal tab is shown.
const PlanDoc = lazy(() => import("../../components/plan-doc").then((m) => ({ default: m.PlanDoc })));
const ArtifactsPanel = lazy(() => import("../artifacts/artifact-panel").then((m) => ({ default: m.ArtifactsPanel })));
const TerminalPanel = lazy(() => import("./terminal-panel").then((m) => ({ default: m.TerminalPanel })));

// ThreadView is a whole thread page: header, chat and, on demand, its changes
// and the plan of its task.
export function ThreadView() {
  const { threadId } = useParams({ strict: false }) as { threadId: string };
  // Read the destination panel before rendering any tabs or running their effects.
  return <ThreadContent key={threadId} threadId={threadId} />;
}

function ThreadContent({ threadId }: { threadId: string }) {
  const panel = useSidePanel(threadId);
  useCommand("thread-panel", panel.toggle);
  // On phones the panel covers the thread: swiping left opens it and right closes it.
  const { progress: swipeProgress, handlers: swipe } = useSwipeDrawer({ side: "right", open: panel.open, setOpen: panel.setOpen });
  const thread = useThread(threadId).data;
  const local = thread?.local;
  const taskId = thread?.task_id ?? null;
  const features = modeFeatures(threadMode(thread));
  const captain = isCaptain(thread);
  // The header switches it and the chat below filters by it.
  const [showInternal, setShowInternal] = useState(false);
  // A chat never keeps code tabs, even when it was opened from a remembered state.
  // A non-captain thread never keeps the crew tab.
  useEffect(() => {
    if (!thread) return;
    const f = modeFeatures(threadMode(thread));
    for (const tab of panel.tabs) {
      const kind = kindOf(tab);
      if ((kind === "diff" && !f.git) || (kind === "files" && !f.files) || (kind === "terminal" && !f.terminal) || (kind === "plan" && !f.tasks) || (kind === "crew" && !isCaptain(thread))) panel.close(tab);
    }
  }, [thread?.mode, thread?.captain_promoted_at, threadId]); // eslint-disable-line react-hooks/exhaustive-deps
  const fullArtifact = !!panel.full;
  // The box over the artifact writes to this same thread, so the chat leaves once it is covered.
  const chatCovered = useSettled(fullArtifact, PANEL_MOVE_MS) && fullArtifact;
  // In a narrow window the panel covers it as well. There the chat stays, to come back to where it was, without its box.
  const boxCovered = usePanelCovers() && panel.open && !!artifactOf(panel.shown) && swipeProgress === null;
  const boxAway = useSettled(boxCovered, PANEL_MOVE_MS) && boxCovered;
  const artifactFace = useArtifactTabs(threadId, panel.tabs);
  // The agent opens or closes a device tab; the user watches what it does.
  const [reference, setReference] = useState<FileReference & { key: string }>();
  const latest = useRef(panel);
  latest.current = panel;
  useEffect(() => {
    const open = () => {
      const file = takeReference(threadId);
      if (!file) return;
      setReference({ ...file, key: uuid() });
      latest.current.show("reference", { name: file.path.split("/").pop() }, true);
    };
    open();
    return events.referenceOpened.on(open);
  }, [threadId]);
  useEffect(() => {
    return events.deviceChanged.on((d) => {
      if (d.thread !== threadId) return;
      const p = latest.current;
      const tab = p.tabs.find((k) => kindOf(k) === "device" && p.meta[k]?.serial === d.serial);
      if (d.action === "close") { if (tab) p.close(tab); return; }
      if (tab) { p.setMeta(tab, { floating: !!d.floating }); p.focus(tab); } else p.show("device", { serial: d.serial, floating: !!d.floating });
    });
  }, [threadId]);
  useEffect(() => {
    return events.browserOpened.on((event) => {
      if (event.thread !== threadId) return;
      const floating = event.floating ?? !window.matchMedia("(min-width: 1024px)").matches;
      const panel = latest.current;
      panel.show("browser", { floating });
      if (floating) panel.setOpen(false);
    });
  }, [threadId]);
  useEffect(() => {
    return events.artifactOpened.on((d) => {
      if (d.thread !== threadId) return;
      latest.current.showArtifact(d.artifact);
    });
  }, [threadId]);
  // The agent opens or closes a terminal; its tab appears in the panel and shows the name the node gives it.
  const qc = useQueryClient();
  const hasTerminal = panel.tabs.some((k) => kindOf(k) === "terminal");
  const terminals = useQuery({ queryKey: qk.threadTerminals(threadId), queryFn: () => terminalApi.list(threadId), enabled: hasTerminal });
  useEffect(() => {
    return events.terminalChanged.on((d) => {
      if (d.thread !== threadId) return;
      const p = latest.current;
      const tab = p.tabs.find((k) => kindOf(k) === "terminal" && p.meta[k]?.terminal === d.terminal);
      if (d.action === "close") { if (tab) p.close(tab); return; }
      if (tab) p.focus(tab); else p.show("terminal", { terminal: d.terminal });
    });
  }, [threadId]);
  useEffect(() => {
    for (const k of panel.tabs) {
      const name = terminals.data?.find((t) => t.id === panel.meta[k]?.terminal)?.name;
      if (kindOf(k) === "terminal" && name && panel.meta[k]?.name !== name) panel.setMeta(k, { name });
    }
  }, [terminals.data, panel.tabs]); // eslint-disable-line react-hooks/exhaustive-deps
  const renameTab = (tab: string, name: string) => {
    const artifact = artifactOf(tab);
    if (artifact) {
      if (name !== artifactFace(tab)?.label) api.artifacts.rename(artifact, name).then((a) => {
        qc.setQueryData(qk.artifact(a.id), a);
        return qc.invalidateQueries({ queryKey: qk.artifacts() });
      }, (error: Error) => window.alert(error.message));
      return true;
    }
    const id = panel.meta[tab]?.terminal;
    if (kindOf(tab) !== "terminal" || !id) return false;
    terminalApi.rename(threadId, id, name).then(() => qc.invalidateQueries({ queryKey: qk.threadTerminals(threadId) }), () => window.alert("Ya hay una terminal con ese nombre."));
    return true;
  };
  const closeTab = (tab: string) => {
    if (kindOf(tab) === "side") void discardEmptySide(tab.slice("side:".length)).then((gone) => { if (gone) return qc.invalidateQueries({ queryKey: qk.threads() }); });
    if (tab === "reference") setReference(undefined);
    const id = panel.meta[tab]?.terminal;
    if (kindOf(tab) === "terminal" && id) void terminalApi.close(threadId, id).catch(() => {});
  };
  // The keyboard follows the mouse: coming back from the panel to the chat returns it to the message box,
  // unless a menu, a dialog or a text selection is in use.
  const toComposer = (e: React.PointerEvent<HTMLDivElement>) => {
    const at = document.activeElement;
    if (e.pointerType !== "mouse" || e.buttons !== 0 || !at || !(at === document.body || at.closest('aside[aria-label="Panel lateral"]'))) return;
    if (document.querySelector('[role="menu"], dialog[open]') || !window.getSelection()?.isCollapsed) return;
    e.currentTarget.querySelector<HTMLTextAreaElement>('textarea[aria-label="Mensaje"]')?.focus({ preventScroll: true });
  };
  const started = !!thread?.messages.some((m) => m.role === "user");
  const nested = !!(thread?.side_of || thread?.parent_id);
  const canSide = !!thread && started && !nested && !thread.archived_at;
  const sideHint = nested ? "Un chat lateral o un subagente no puede abrir otro" : thread?.archived_at ? "Restaura el hilo para abrir un chat lateral" : "Envía antes el primer mensaje del hilo";
  const pickTab = (kind: string) => {
    if (kind !== "side") return false;
    openSide(threadId).then(() => qc.invalidateQueries({ queryKey: qk.threads() }), (error: Error) => window.alert(error.message));
    return true;
  };
  const browserKeyboard = useRef<HTMLTextAreaElement>(null);
  const floatingBrowser = panel.tabs.includes("browser") && !!panel.meta.browser?.floating;
  const dockBrowser = () => panel.show("browser", { floating: false }, true);
  const browserView = (
    <BrowserPanel keyboard={browserKeyboard} compact={floatingBrowser} threadId={threadId} remote={local === false}>
      {floatingBrowser && <div data-browser-handle="move" title="Mover ventana" className="grid h-11 min-w-8 flex-1 touch-none cursor-move select-none place-items-center">
        <span className="h-2 w-8 rounded-sm border-y-2 border-slate-400" />
      </div>}
      {!window.doryDesktop?.browser && <button type="button" className="h-11 px-1" onClick={() => browserKeyboard.current?.focus({ preventScroll: true })}>Teclado</button>}
      {floatingBrowser ? <>
        <button type="button" className="py-1" onClick={dockBrowser}>Ampliar</button>
        <button type="button" className="py-1" onClick={() => panel.setMeta("browser", { floating: false })}>Ocultar</button>
      </> : <button type="button" className="py-1" onClick={() => {
        panel.setMeta("browser", { floating: true });
        panel.setOpen(false);
      }}>Flotar sobre el chat</button>}
    </BrowserPanel>
  );
  const deviceView = (k: string, floating = false) => <DevicePanel key={k} node={thread?.node_id ?? "local"} serial={panel.meta[k]?.serial ?? null} floating={floating} onFloat={(v) => panel.setMeta(k, { floating: v })}
    onSerial={(serial, name) => panel.setMeta(k, serial ? { serial, ...(panel.meta[k]?.name ? {} : { name }) } : { serial: undefined })} />;
  const tabs: PanelTabs = {
    onPick: pickTab, onCloseTab: closeTab, hints: { side: sideHint },
    tabLabel: (k) => kindOf(k) === "side" ? <SideTabLabel id={k.slice("side:".length)} /> : artifactFace(k)?.label,
    tabIcon: (k) => artifactFace(k)?.icon,
    available: [...(captain ? ["crew" as const] : []), ...(canSide ? ["side" as const] : []), ...(local && features.git ? ["diff" as const] : []), ...(taskId && features.tasks ? ["plan" as const] : []), "artifacts" as const, ...(features.files ? ["files" as const] : []), "device" as const, ...(features.terminal ? ["terminal" as const] : []), "browser" as const],
  };
  return (
    // The view takes the page's right padding but for one pixel, so the scroll bar runs along the edge.
    <div {...(fullArtifact ? {} : swipe)} className="relative flex max-sm:-mx-2 max-lg:overflow-x-clip h-[calc(100dvh_-_var(--page-chrome)_-_var(--tabbar))] min-h-0 sm:-mr-[15px]">
      {/* The panel toggle is pinned to the page corner, so opening or expanding the panel never moves it. */}
      <div className={`absolute right-2 -top-1 z-30 sm:-top-2 ${panel.open || swipeProgress !== null ? "max-lg:z-[45]" : ""} ${hasWindowClose ? "sm:right-[4.4375rem]" : "sm:right-[0.6875rem]"}`}><SidePanelToggle panel={panel} /></div>
      {/* Only the chat rises with the phone keyboard; the side panel next to it stays whole (native-keyboard.ts). */}
      <div onPointerEnter={toComposer} inert={panel.expanded} className="keyboard-follow flex min-h-0 min-w-0 flex-1 flex-col overflow-x-clip max-sm:px-2">
        <Header threadId={threadId} panel={panel} showInternal={showInternal} setShowInternal={setShowInternal} />
        {!chatCovered && <ThreadChat threadId={threadId} underHeader boxAway={boxAway} showInternal={showInternal} />}
      </div>
      <SidePanel panel={panel} threadId={threadId} progress={swipeProgress} onRename={renameTab} {...tabs}
        render={(k) => (k === "crew" ? <CaptainCrewPanel captainId={threadId} active={panel.open && panel.shown === "crew"} /> : kindOf(k) === "side" ? (panel.open ? <SideChat key={k} hostId={threadId} id={k.slice("side:".length)} onGone={() => panel.close(k)} /> : null) : k === "reference" ? <ReferencePreview project={thread?.project_id ?? null} key={reference?.key} file={reference} onSaved={() => panel.close(k)} /> : kindOf(k) === "artifacts" ? <Suspense fallback={null}><ArtifactsPanel key={k} tab={k} threadId={threadId} projectId={thread?.project_id ?? null} panel={panel} /></Suspense> : k === "diff" ? <Changes threadId={threadId} messages={thread?.messages} active={panel.open && panel.shown === "diff"} /> : k === "files" ? <FilesPanel threadId={threadId} active={panel.open && panel.shown === "files"} /> : k === "browser" ? (floatingBrowser ? <Button variant="ghost" onClick={dockBrowser}>Volver al panel</Button> : panel.open || window.doryDesktop?.browser ? browserView : null) : kindOf(k) === "terminal" ? <Suspense fallback={null}><TerminalPanel threadId={threadId} tab={k} id={panel.meta[k]?.terminal} active={panel.open && panel.shown === k} onId={(id) => panel.setMeta(k, { terminal: id })} /></Suspense> : kindOf(k) === "device" ? (panel.open ? (panel.meta[k]?.floating
          ? <div className="grid h-full place-items-center p-6 text-center text-sm text-slate-500 dark:text-muted"><div className="space-y-2"><p>El dispositivo flota sobre el chat.</p><Button variant="ghost" onClick={() => panel.setMeta(k, { floating: false })}>Abrir en el panel lateral</Button></div></div>
          : deviceView(k)) : null) : taskId && <Suspense fallback={null}><PlanDoc key={taskId} taskId={taskId} thread={thread} /></Suspense>)} />
      {floatingBrowser && <FloatingBrowser key={threadId} id={`${threadId}:browser`}>{browserView}</FloatingBrowser>}
      {panel.tabs.filter((k) => kindOf(k) === "device" && panel.meta[k]?.floating).map((k) => <FloatingWindow key={k} id={`${threadId}:${k}`}>{deviceView(k, true)}</FloatingWindow>)}
    </div>
  );
}

function useThread(threadId?: string) {
  const view = useThreadView(threadId, { staleTime: 5_000 });
  useThreadLive(view.data?.archived_at ? undefined : threadId);
  return view;
}

// TaskCard opens the thread's task as a side card in the place of the details
// card, with the same component the board uses. On phones, and while the side
// panel is open, it closes on any click outside, like the details card.
function TaskCard({ threadId, taskId, open, setOpen, popup }: { threadId: string; taskId: string; open: boolean; setOpen: (v: boolean) => void; popup: boolean }) {
  const wrap = useRef<HTMLDivElement>(null);
  const card = useRef<HTMLDivElement>(null);
  useAnchor({ open, trigger: wrap, panel: card, at: "thread top-right" });
  useEffect(() => {
    if (!popup || !open) return;
    // A question or a form opened from the card is not outside it.
    const asking = () => !!document.querySelector('dialog[open], [aria-modal="true"]');
    const close = (e: Event) => { if (!asking() && !wrap.current?.contains(e.target as Node) && !(e.target instanceof Element && e.target.closest("[data-task-launch], [data-sheet], [data-quote-ui], .notif-in:has(> [role=listbox])"))) setOpen(false); };
    // A tap inside an embedded page only reaches this window as a loss of focus.
    const blur = () => { if (!asking() && document.activeElement instanceof HTMLIFrameElement && !wrap.current?.contains(document.activeElement)) setOpen(false); };
    document.addEventListener("pointerdown", close, true);
    window.addEventListener("blur", blur);
    return () => { document.removeEventListener("pointerdown", close, true); window.removeEventListener("blur", blur); };
  }, [popup, open, setOpen]);
  return (
    <div ref={wrap} className="shrink-0">
      <button type="button" onClick={() => setOpen(!open)} title="Ver la tarea" aria-label="Ver la tarea" aria-expanded={open} className={headerButton(open)}><Icon icon={Kanban} className="size-4 max-sm:size-5" /></button>
      {open && (
        <div ref={card} className={`popup notif-in fixed z-30 ${headerCardHeight} w-[min(24rem,calc(100vw-1rem))] overflow-y-auto p-4`}>
          <TaskDetail key={taskId} id={taskId} threadId={threadId} layout="side" onClose={() => setOpen(false)} />
        </div>
      )}
    </div>
  );
}

function Header({ threadId, panel, showInternal, setShowInternal }: { threadId: string; panel: SidePanelState; showInternal: boolean; setShowInternal: (v: boolean) => void }) {
  const qc = useQueryClient();
  const t = useThread(threadId).data;
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState("");
  const act = useThreadAction(threadId, {
    onSuccess: (_, body) => {
      if (body.action === "read") return;
      qc.invalidateQueries({ queryKey: qk.thread(threadId) });
      qc.invalidateQueries({ queryKey: qk.threads() });
    }
  });
  const [projectMenu, setProjectMenu] = useState<{ x: number; y: number } | null>(null);
  const [moveMenu, setMoveMenu] = useState<{ x: number; y: number } | null>(null);
  const features = modeFeatures(threadMode(t));
  const chat = threadMode(t) === "chat";
  const projects = useProjects();
  const project = t?.project_id ? projects.data?.find((p) => p.id === t.project_id) : undefined;
  const navigate = useNavigate();
  const mobile = useMobile();
  // On phones the details card starts with the title and a line that says where the thread belongs; a tap on both opens what the desktop header has as links.
  const fromId = t?.parent_id || t?.side_of || t?.origin_id || "";
  const from = useThreadSummary(fromId, { enabled: mobile && !!fromId, staleTime: 60_000 }).data?.title || "otro hilo";
  const relation = !fromId ? "" : t?.parent_id ? `Subagente de ${from}` : t?.side_of ? `Chat lateral de ${from}` : `Creado desde ${from}`;
  const place = [chat ? "Chat" : project?.name ?? (t?.project_id ? "" : "Sin proyecto"), relation].filter(Boolean).join(" · ");
  const extra: ContextAction[] = !mobile ? [] : [
    ...(fromId ? [{ label: t?.parent_id ? "Ir al hilo padre" : "Ir al hilo de origen", icon: <Icon icon={ArrowBendLeftUp} className="size-4" />, run: () => void navigate({ to: "/threads/$threadId", params: { threadId: fromId } }) }] : []),
    ...(t?.side_of ? [{ label: "Abrir en el panel", icon: <Icon icon={SidebarSimple} className="size-4 -scale-x-100" />, run: () => { showSideTab(fromId, t.id); void navigate({ to: "/threads/$threadId", params: { threadId: fromId } }); } }] : []),
    ...(project && features.workspace ? [{ label: "Editar proyecto", icon: <ProjectIcon project={project} className="size-4" />, run: () => void navigate({ to: "/projects/$id", params: { id: project.id } }) }] : []),
  ];
  const menu = useThreadMenu(t, { extra, onRename: () => { if (t) { setTitle(t.title); setEditing(true); } } });
  const offline = !!t?.state_stale;
  const canMoveProject = !!t && !t.parent_id && !t.archived_at && !t.project_id && !t.branch && !chat;
  const moveDisabledReason = !canMoveProject ? undefined
    : offline ? "El entorno no está conectado"
    : t.status === "working" ? "Espera a que termine el turno actual para mover el hilo"
    : !(projects.data?.length) ? "No hay proyectos disponibles"
    : undefined;
  // Opening a thread marks it as read.
  useEffect(() => {
    if (t?.unread && !t.archived_at && t.status !== "working") act.mutate({ action: "read" });
  }, [t?.id, t?.status, t?.unread, t?.archived_at, t?.last_activity_at]); // eslint-disable-line react-hooks/exhaustive-deps
  // A read already in flight can reach the server after archival.
  const obsoleteRead = t?.archived_at && act.variables?.action === "read" && act.error instanceof ApiError && act.error.status === 404;
  const headerError = obsoleteRead ? menu.error : act.error ?? menu.error;
  useEffect(() => {
    if (!headerError) return;
    showToast({ kind: "thread.error", title: headerError instanceof Error ? headerError.message : String(headerError) });
  }, [headerError]);
  // Like the details card, each thread remembers whether its task card was left open.
  // On phones it is a pop-up: it starts closed and leaves the remembered state alone.
  const taskKey = storageKeys.threadTask(threadId);
  const readTask = () => { try { return !mobile && storage.get(taskKey) === "1"; } catch { return false; } };
  // The captain pop-up, the task card and the details card show one at a time.
  const [cards, dispatch] = useReducer(headerCards, null, () => ({ task: readTask(), captain: false }));
  useEffect(() => dispatch({ type: "restore", task: readTask() }), [taskKey, mobile]); // eslint-disable-line react-hooks/exhaustive-deps
  const rememberTask = useCallback((v: boolean) => { if (mobile) return; try { if (v) storage.set(taskKey, "1"); else storage.remove(taskKey); } catch { /* per-viewer only */ } }, [taskKey, mobile]);
  const setTaskOpen = useCallback((v: boolean) => { dispatch({ type: "task", open: v }); rememberTask(v); }, [rememberTask]);
  const setCaptainOpen = useCallback((v: boolean) => { dispatch({ type: "captain", open: v }); if (v) rememberTask(false); }, [rememberTask]);
  const taskOpen = cards.task, captainOpen = cards.captain;
  const captain = isCaptain(t);
  // Beside an open panel there may be no room for the words of the captain pill.
  const [titleRef, narrowTitle] = useNarrow(19);
  const saveTitle = () => { setEditing(false); menu.renameTo(title); };
  const renameForm = (
    <form className="min-w-0 flex-1" onSubmit={(e) => { e.preventDefault(); saveTitle(); }}>
      <input autoFocus value={title} aria-label="Título del hilo" onChange={(e) => setTitle(e.target.value)} onFocus={(e) => e.currentTarget.select()} onBlur={saveTitle} onKeyDown={(e) => { if (e.key === "Escape") { setTitle(t?.title ?? ""); setEditing(false); } }} className="-mx-1.5 w-full rounded border-0 bg-black/5 px-1.5 py-0.5 font-semibold outline-none ring-0 focus:outline-none focus:ring-0 dark:bg-white/10" />
    </form>
  );
  const titleHeading = t && (
    <h1 className={`min-w-0 cursor-text truncate font-semibold ${captain ? "" : "flex-1"}`} title={`${t.title} · doble clic para renombrar`} onDoubleClick={() => { setTitle(t.title); setEditing(true); }} onContextMenu={menu.open}><AnimatedTitle id={t.id} text={t.title || "Hilo"} /></h1>
  );
  // On phones the header has no title: it opens the details card, with the menu of the thread.
  const heading = mobile && t && (
    <div className="mx-2.5 flex pb-1">
      {editing ? <div className="flex min-w-0 flex-1 px-3 py-1.5">{renameForm}</div> : (
      <button type="button" onPointerDown={(e) => { if (menu.opened) e.stopPropagation(); }} onClick={(e) => menu.toggleFrom(e.currentTarget)} onContextMenu={menu.open} title={t.title} aria-haspopup="menu" aria-expanded={menu.opened} className="block w-full min-w-0 rounded-lg px-1.5 py-1.5 text-left active:bg-slate-100 dark:active:bg-raised">
        <span className="flex items-center gap-1 text-[0.9375rem] font-semibold leading-5"><span className="min-w-0 flex-1 truncate"><AnimatedTitle id={t.id} text={t.title || "Hilo"} /></span><Icon icon={CaretDown} aria-hidden="true" className="size-3.5 shrink-0 text-slate-500 dark:text-muted" /></span>
        <span className="flex items-center gap-1 text-xs font-normal leading-4 text-slate-500 dark:text-muted">{chat ? <Icon icon={ChatCircle} aria-hidden="true" className="size-3.5 shrink-0" /> : <ProjectIcon project={project} className="size-3.5 shrink-0" />}<span className="truncate">{place}</span></span>
      </button>
      )}
    </div>
  );
  return (
    <div className={`relative z-20 flex shrink-0 items-center gap-2 max-sm:pointer-events-none max-sm:-mt-1 max-sm:mb-1 max-sm:h-12 max-sm:pl-14 max-sm:pr-14 sm:pb-2 sm:pl-3 ${hasWindowClose ? "sm:pr-[6.5rem]" : "sm:pr-11"} transition-[padding,margin] duration-[260ms] ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none sm:-mt-2 ${panel.open ? "lg:!pr-1" : ""} ${panel.open ? "sm:mr-[7px] lg:mr-0" : "sm:mr-[7px]"} ${captain && !mobile ? `[&>:is(a,span)]:shrink-[999] [&>:is(a,span)]:overflow-hidden ${narrowTitle ? "[&>a]:px-0" : ""}` : ""}`}>
      {t && !mobile && features.workspace && (project ? (
        <span className="flex min-w-0 max-w-[40%] shrink items-center gap-2 text-slate-500 dark:text-muted" title={project.name} onContextMenu={(e) => { e.preventDefault(); setProjectMenu({ x: e.clientX, y: e.clientY }); }}>
          <ProjectIcon project={project} />
          <span className="truncate">{project.name}</span>
          <span aria-hidden="true">/</span>
        </span>
      ) : !t.project_id && (
        <span className="flex min-w-0 max-w-[40%] shrink items-center gap-2 text-slate-500 dark:text-muted">
          {canMoveProject ? (
            <button
              type="button"
              disabled={!!moveDisabledReason}
              title={moveDisabledReason ?? "Mover a proyecto"}
              aria-label="Sin proyecto · Mover a proyecto"
              aria-haspopup="menu"
              aria-expanded={!!moveMenu}
              onClick={(e) => {
                const r = e.currentTarget.getBoundingClientRect();
                setMoveMenu({ x: r.left, y: r.bottom + 4 });
              }}
              className="-mx-1 flex min-w-0 cursor-pointer items-center gap-2 rounded-md px-1 py-0.5 text-slate-500 hover:bg-slate-100 hover:text-slate-700 disabled:cursor-default disabled:hover:bg-transparent disabled:hover:text-slate-500 dark:text-muted dark:hover:bg-raised dark:hover:text-text dark:disabled:hover:bg-transparent dark:disabled:hover:text-muted"
            >
              <ProjectIcon />
              <span className="truncate">Sin proyecto</span>
            </button>
          ) : (
            <span className="flex min-w-0 items-center gap-2" title="Sin proyecto">
              <ProjectIcon />
              <span className="truncate">Sin proyecto</span>
            </span>
          )}
          <span aria-hidden="true">/</span>
        </span>
      ))}
      {t?.parent_id && !mobile && <ParentBreadcrumb parentId={t.parent_id} />}
      {!t ? (
        <span className="min-w-0 flex-1" />
      ) : mobile ? (
        <><h1 className="sr-only">{t.title || "Hilo"}</h1><div className="flex min-w-0 flex-1 justify-center">{captain && <CaptainPill threadId={threadId} status={t.captain_status} open={captainOpen} setOpen={setCaptainOpen} showInternal={showInternal} setShowInternal={setShowInternal} onOpenCrew={() => showPanelTab(threadId, "crew")} />}</div></>
      ) : captain ? (
        // The title gives way to the pill, which never shrinks over the buttons.
        // The grid's narrowest size is the pill and the gap: the title counts for nothing there.
        <div ref={titleRef} className={`grid flex-[1_1_14rem] items-center justify-start gap-2 ${editing ? "grid-cols-[minmax(0,1fr)_auto]" : "grid-cols-[minmax(0,max-content)_auto]"}`}>
          {editing ? renameForm : titleHeading}
          <CaptainPill threadId={threadId} status={t.captain_status} compact={narrowTitle} open={captainOpen} setOpen={setCaptainOpen} showInternal={showInternal} setShowInternal={setShowInternal} onOpenCrew={() => showPanelTab(threadId, "crew")} />
        </div>
      ) : editing ? renameForm : titleHeading}
      {chat && !mobile && <Badge><span className="inline-flex items-center gap-1"><Icon icon={ChatCircle} className="size-3" />Chat</span></Badge>}
      {mobile ? null : t?.side_of ? <SideOrigin id={t.id} hostId={t.side_of} /> : t?.origin_id && !t?.parent_id && <ParentLink parentId={t.origin_id} origin />}
      <div className={mobile ? "popup pointer-events-auto flex h-12 shrink-0 items-center rounded-full" : "contents"}>
      {features.tasks && t?.task_id && <TaskCard threadId={threadId} taskId={t.task_id} open={taskOpen} setOpen={setTaskOpen} popup={panel.open || mobile} />}
      {t ? (
        <ThreadInfo t={t} heading={heading} popup={panel.open} hidden={(!!t.task_id && taskOpen) || captainOpen} onOpen={() => { setTaskOpen(false); setCaptainOpen(false); }} diff={panel.open && panel.active === "diff"} toggleDiff={() => { if (panel.open && panel.active === "diff") panel.toggle(); else { setTurnFilter(threadId, null); panel.show("diff"); } }} />
      ) : (
        <button type="button" disabled aria-label="Detalles del hilo" className={`${headerButton(false)} shrink-0`}><Icon icon={Info} className="size-4 max-sm:size-5" /></button>
      )}
      </div>
      {menu.menu}
      {projectMenu && project && <ContextMenu x={projectMenu.x} y={projectMenu.y} label="Acciones del proyecto" onClose={() => setProjectMenu(null)} actions={[{ label: "Editar proyecto", run: () => navigate({ to: "/projects/$id", params: { id: project.id } }) }]} />}
      {moveMenu && canMoveProject && !moveDisabledReason && (
        <ContextMenu
          x={moveMenu.x}
          y={moveMenu.y}
          label="Mover a proyecto"
          onClose={() => setMoveMenu(null)}
          actions={(projects.data ?? []).map((p) => ({
            label: p.name,
            icon: <ProjectIcon project={p} className="size-4" />,
            run: () => act.mutate({ action: "move_project", project_id: p.id }),
          }))}
        />
      )}
    </div>
  );
}

// SideOrigin is how a side chat in the main view goes back to its thread, or
// back into the panel of it.
function SideOrigin({ id, hostId }: { id: string; hostId: string }) {
  const open = useOpenConversation();
  return (
    <>
      <ParentLink parentId={hostId} origin />
      <button type="button" {...open({ id, side_of: hostId }, "panel")} className="shrink-0 rounded px-1.5 py-0.5 text-xs text-slate-500 hover:bg-slate-100 dark:text-muted dark:hover:bg-raised">Abrir en el panel</button>
    </>
  );
}

// useNarrow tells whether the element it is given to is narrower than rems of the interface font.
function useNarrow(rems: number) {
  const [el, setEl] = useState<HTMLElement | null>(null);
  const [narrow, setNarrow] = useState(false);
  useLayoutEffect(() => {
    if (!el) return;
    const measure = () => setNarrow(el.clientWidth < rems * parseFloat(getComputedStyle(document.documentElement).fontSize));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [el, rems]);
  return [setEl, narrow] as const;
}

export function StatusDot({ status }: { status: string }) {
  if (status === "working") return <Icon icon={CircleNotch} className="size-4 shrink-0 animate-spin text-info" aria-label="Trabajando" />;
  if (status === "waiting") return <Icon icon={WarningCircle} className="size-4 shrink-0 text-warning-text" weight="fill" aria-label="Te necesita" />;
  if (status === "error") return <Icon icon={XCircle} className="size-4 shrink-0 text-danger-text" weight="fill" aria-label="Error" />;
  return <Icon icon={Circle} className="size-3 shrink-0 text-slate-400 dark:text-muted" weight="fill" aria-label="Inactivo" />;
}

// ThreadChat is the conversation and its composer; the PR page embeds it too.
export function ThreadChat({ threadId, embedded, underHeader, boxAway, panelThreadId, showInternal }: { threadId?: string; embedded?: boolean; underHeader?: boolean; boxAway?: boolean; panelThreadId?: string; showInternal?: boolean }) {
  return threadId ? <ThreadConversation key={threadId} threadId={threadId} embedded={embedded} underHeader={underHeader} boxAway={boxAway} panelThreadId={panelThreadId} showInternal={showInternal} /> : null;
}

// embedded is a chat shown in the side panel, next to another one.
// boxAway leaves it without its box while another one writes to the same thread.
// underHeader makes the chat reach the top of the screen on phones, behind the floating buttons of the header and the clock.
function ThreadConversation({ threadId, embedded = false, underHeader = false, boxAway = false, panelThreadId, showInternal = false }: { threadId: string; embedded?: boolean; underHeader?: boolean; boxAway?: boolean; panelThreadId?: string; showInternal?: boolean }) {
  const view = useThread(threadId);
  const t = view.data;
  const captain = isCaptain(t);
  const captainOverview = useThreadCaptain(t?.id ?? "", { enabled: captain && !!t?.id, refetchInterval: 5000 });
  // Preparation saves the user message before fetching. On sync failure
  // the same turn returns to the queue, where it remains actionable.
  const rawMessages = useMemo(() => {
    if (!t) return [];
    if (t.blocked_reason !== "sync_failed" || !t.queue.length) return t.messages;
    const queued = new Set(t.queue.map((q) => q.run_id));
    return t.messages.filter((m) => m.role !== "user" || !m.run_id || !queued.has(m.run_id));
  }, [t]);
  const messages = useMemo(
    () => (captain ? filterCaptainMessages(rawMessages, showInternal) : rawMessages),
    [captain, rawMessages, showInternal],
  );
  const features = modeFeatures(threadMode(t));
  const last = t?.last_turn_model;
  const pending = t?.local && last && (
    last.provider !== t.provider ||
    ((last.model !== null || (last.reported_model && t.model)) && last.model !== t.model && last.reported_model !== t.model)
  ) ? { from: last, to: { provider: t.provider, model: t.model }, handoff: last.provider !== t.provider } : undefined;
  const quotes = useDraftQuotes(threadId);
  const composerInput = useRef<HTMLTextAreaElement>(null);
  const { scroller, onScroll, follow, jump, away } = useFollow([messages, t?.queue, t?.running, quotes.length]);
  // Opening another thread starts at its end, wherever the last one was left.
  useLayoutEffect(() => { follow(); }, [threadId, !!t]); // eslint-disable-line react-hooks/exhaustive-deps
  // Opening a thread, as after sending the first message from home, leaves
  // the keyboard in its box unless something else holds it; not on phones,
  // where it would pop the keyboard up.
  useEffect(() => {
    const current = document.activeElement;
    if (t && (!current || current === document.body) && window.matchMedia("(min-width: 640px)").matches) composerInput.current?.focus({ preventScroll: true });
  }, [threadId, !!t]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (t && takeSideFocus(threadId)) composerInput.current?.focus({ preventScroll: true });
  }, [threadId, !!t]); // eslint-disable-line react-hooks/exhaustive-deps
  // A new quote, from the chat or from the diff, takes the focus to the box.
  const quoteCount = useRef(quotes.length);
  useEffect(() => {
    if (quotes.length > quoteCount.current && !document.activeElement?.closest("[data-file-path]")) {
      composerInput.current?.focus({ preventScroll: true });
    }
    quoteCount.current = quotes.length;
  }, [quotes.length]);
  const quote = (text: string, reply: string, code?: CodeRef, artifact?: ArtifactQuoteRef, origin?: string) => addDraftQuote(threadId, { id: uuid(), text, reply, code, artifact, origin });
  const canAskSide = !!t && !embedded && !t.side_of && !t.parent_id && !t.archived_at;
  const askSide = (text: string) => {
    openSide(threadId).then((side) => addDraftQuote(side.id, { id: uuid(), text, reply: "", origin: `Respuesta de «${t?.title ?? "hilo principal"}» (${threadId})` }), (error: Error) => window.alert(error.message));
  };
  const removeQuotes = useCallback((ids: string[]) => removeDraftQuotes(threadId, ids), [threadId]);
  // Entering the chat with the pointer takes the keyboard to its box, so
  // dictation and Enter work without a click after the side panels. Only a real
  // mouse: on a touch screen every tap enters too, and would open the keyboard.
  const takeFocus = (e: React.PointerEvent<HTMLElement>) => {
    const box = composerInput.current;
    if (!box || e.pointerType !== "mouse" || document.querySelector('dialog[open],[role=dialog],[role=alertdialog],[role=menu],[role=listbox]')) return;
    const current = document.activeElement;
    if (current && current !== document.body && e.currentTarget.contains(current)) return;
    if (window.getSelection()?.toString()) return;
    void window.doryDesktop?.browser?.focusUI?.();
    box.focus({ preventScroll: true });
  };
  if (view.error) return <div className="p-4"><ErrorText error={view.error} /></div>;
  // Air between the index and the text when the chat is narrow; the box below lines up with it.
  const railRoom = embedded ? "" : "sm:pl-4";
  return (
    <section data-chat-scope={threadId} data-notice-status={t?.state_stale ? undefined : t?.status} data-notice-activity={t?.last_activity_at} className={`relative flex min-h-0 flex-1 flex-col ${underHeader ? "max-sm:-mt-[calc(3.75rem_+_var(--safe-top))]" : ""}`} onPointerEnter={takeFocus}>
      {/* Where the cards of the header open (anchor.ts): always below its buttons. */}
      {!embedded && <div data-area="thread" aria-hidden="true" className={`pointer-events-none absolute inset-0 ${underHeader ? "max-sm:top-[calc(3.75rem_+_var(--safe-top))]" : ""}`} />}
      {!embedded && t?.captain_id && <CaptainWorkerBar thread={t} underHeader={underHeader} />}
      {t?.local && !boxAway && <QuoteSelection scope={threadId} embedded={embedded} onAskSide={canAskSide ? askSide : undefined} onQuote={quote} />}
      {/* No divider under the header: the conversation fades out as it scrolls under it; on phones it dims from the buttons up, without hiding it. */}
      <div aria-hidden="true" className={`pointer-events-none absolute inset-x-0 top-0 z-10 h-10 bg-gradient-to-b from-slate-50 to-transparent dark:from-canvas sm:right-3 ${underHeader ? "max-sm:h-[calc(4.5rem_+_var(--safe-top))] max-sm:from-slate-50/85 max-sm:via-slate-50/65 max-sm:dark:from-canvas/85 max-sm:dark:via-canvas/65" : ""}`} />
      <div ref={scroller} data-scroller onScroll={onScroll} className={`min-h-0 flex-1 overflow-y-auto pt-10 pb-10 [overflow-anchor:none] sm:[scrollbar-gutter:stable] ${underHeader && !t?.captain_id ? "max-sm:pt-[calc(4.5rem_+_var(--safe-top))]" : ""} ${railRoom}`}>
        <div className="mx-auto w-full max-w-[55.2rem] space-y-4 px-2 sm:px-6">
          {t && messages.length === 0 && !t.queue.length && <p className="py-10 text-center text-sm text-slate-500 dark:text-muted">Sin mensajes todavía. Escribe abajo para empezar.</p>}
          {t && (
            <RefOpeners thread={t} panelThreadId={panelThreadId}>
              <Messages key={t.id} threadId={t.id} messages={messages} running={t.running} preparing={!t.last_turn_model} prepPhase={t.prep_phase} prepBranch={t.prep_branch} hideChanges={!features.git} />
              <UsageLimitRecovery t={t} />
              <SyncFailedRecovery t={t} />
            </RefOpeners>
          )}
          {t && <Queue t={t} />}
          {t && !t.local && <p className="rounded-md bg-warning-subtle px-3 py-2 text-sm text-warning-text">Este hilo corre en otro nodo.</p>}
        </div>
      </div>
      {t && !embedded && <ThreadIndex messages={messages} scroller={scroller} onJump={jump} />}
      {/* Same fade right above the composer so messages do not clip sharply against it. */}
      <div aria-hidden="true" className="relative h-0">
        <div className="pointer-events-none absolute inset-x-0 bottom-0 z-10 h-10 bg-gradient-to-t from-slate-50 to-transparent dark:from-canvas sm:right-3" />
      </div>
      <ToEnd away={away} follow={follow} />
      {/* The scroller always reserves its 10px scrollbar, so the box leaves the same 10px to line up with the messages. */}
      <div className={`pr-2.5 max-sm:flex max-sm:min-h-0 max-sm:flex-col max-sm:pr-0 ${railRoom}`}>
        {pending && <div className="mx-auto w-full max-w-[55.2rem] px-2 sm:px-6"><ModelChangeDivider change={pending} pending /></div>}
        {captain && t && <CaptainRequests captainId={t.id} requests={captainOverview.data?.requests ?? []} />}
        {t && !boxAway && <RefOpeners thread={t} panelThreadId={panelThreadId}><Composer key={t.id} t={t} onSent={follow} area={composerInput} quotes={quotes} onRemoveQuotes={removeQuotes} /></RefOpeners>}
      </div>
    </section>
  );
}

function Changes({ threadId, messages, active }: { threadId: string; messages?: Message[]; active: boolean }) {
  const base = useDiffBase(threadId);
  // The tab shows the whole thread against its base, or one turn the chat's box chose.
  const filter = useTurnFilter(threadId);
  const turns = useMemo(() => changeTurns(messages ?? []), [messages]);
  const turnIndex = turns.findIndex((x) => x.id === filter.turn);
  const turn = turnIndex >= 0 ? turns[turnIndex] : undefined;
  const turnSourceMsgs = useMemo(() => {
    if (!turn || !messages) return [];
    const wanted = new Set(turn.messageIds);
    return messages.filter((m) => wanted.has(m.id));
  }, [turn, messages]);
  const turnDetail = useMessageDetail(turnSourceMsgs, active && !!turn?.trimmed);
  const turnText = useMemo(() => {
    if (!turn) return "";
    if (!turn.trimmed) return turnDiff(turn.files);
    return turnDiff(turnFiles(turnDetail.messages));
  }, [turn, turnDetail.messages]);
  const focus = useMemo(() => (filter.path ? { path: filter.path, seq: filter.seq } : undefined), [filter]);
  // The diff's buttons (files, view) go in this header, beside the choice of base.
  const [tools, setTools] = useState<HTMLElement | null>(null);
  // A comment on selected lines is added to the thread's message box as a
  // reference to that code; it goes with the next message the user sends.
  const comment = useCallback(async (s: Suggestion) => {
    addDraftQuote(threadId, { id: uuid(), text: s.snippet, reply: s.question, code: { path: s.path, start: s.start, end: s.end } });
  }, [threadId]);
  // The panel stays mounted once opened: poll only while the diff is on screen.
  const diff = useThreadDiff(threadId, base, { refetchInterval: active ? 5000 : false });
  return (
    <>
      {diff.data?.branch && <div className="flex items-center gap-2 border-b border-slate-200 px-3 py-1.5 text-xs text-slate-500 dark:text-muted dark:border-border">
        {turns.length > 0 && <Chip at="bottom-right" title="Qué cambios se muestran" icon={<Icon icon={ClockCounterClockwise} className="size-4 shrink-0" />} value={turn ? turn.id : ""} onChange={(v) => setTurnFilter(threadId, v || null)}
          options={[{ value: "", label: "Todo el hilo" }, ...turns.map((x, i) => ({ value: x.id, label: `Turno ${i + 1} · ${x.files.length} ${x.files.length === 1 ? "fichero" : "ficheros"}` }))]} />}
        {!turn && diff.data.base && <Chip at="bottom-right" title="Contra qué se comparan los cambios" icon={<Icon icon={GitDiff} className="size-4 shrink-0" />} value={diff.data.base} onChange={(v) => setDiffBase(threadId, v)}
          options={[{ value: "HEAD", label: "Sin commitear" }, ...[...new Set([...(diff.data.branches ?? []), ...(diff.data.base !== "HEAD" ? [diff.data.base] : [])])].map((b) => ({ value: b, label: `Contra ${b}` }))]} />}
        <span ref={setTools} className="flex items-center gap-1.5" />
        <span className="ml-auto min-w-0 truncate">{diff.data.branch}</span>
      </div>}
      <ErrorText error={diff.error} />
      {turn ? (
        turnDetail.loading ? (
          <p className="p-4 text-sm text-slate-500 dark:text-muted">Cargando…</p>
        ) : turnDetail.error ? (
          <div className="flex items-center gap-2 p-4 text-sm text-danger-text">
            <span>{turnDetail.error instanceof Error ? turnDetail.error.message : "No se pudo cargar el detalle."}</span>
            <button type="button" onClick={() => void turnDetail.refetch()} className="rounded border border-danger-border px-2 py-0.5 text-xs font-medium hover:bg-danger-subtle">
              Reintentar
            </button>
          </div>
        ) : (
          <Diff key={turn.id} text={turnText} focus={focus} fill toolsHost={tools} onSuggest={comment} steerable={false} />
        )
      )
        : diff.data && (diff.data.diff ? <Diff text={diff.data.diff} fill toolsHost={tools} onSuggest={comment} steerable={false} /> : <p className="p-4 text-sm text-slate-500 dark:text-muted">Sin cambios todavía.</p>)}
    </>
  );
}

// ExternalView shows a conversation started in a harness, read-only, and
// continues it as a Dory thread that resumes the same session.
export function ExternalView() {
  const { node, provider, id } = useParams({ strict: false }) as { node: string; provider: string; id: string };
  const navigate = useNavigate();
  const qc = useQueryClient();
  const providers = useNodeProviders(node);
  const providerName = providers.data?.find((p) => p.id === provider)?.name ?? provider;
  const view = useExternalSession(node, provider, id);
  const adopt = useAdoptSession(node, provider, id, {
    onSuccess: (r) => { qc.invalidateQueries({ queryKey: qk.threads() }); qc.invalidateQueries({ queryKey: qk.external() }); navigate({ to: "/threads/$threadId", params: { threadId: r.thread_id } }); }
  });
  const s = view.data?.session;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className={`flex shrink-0 flex-wrap items-center gap-2 border-b border-slate-200 px-3 py-2 dark:border-border ${menuInset}`}>
        <ProviderIcon driver={provider} />
        <h1 className="min-w-0 flex-1 truncate font-semibold">{s?.title ?? "Conversación"}</h1>
        {s?.dir && <span className="hidden truncate font-mono text-xs text-slate-500 dark:text-muted sm:block">{s.dir}</span>}
        <Button onClick={() => adopt.mutate()} disabled={adopt.isPending}>Continuar en Dory</Button>
      </div>
      <div data-scroller className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-[55.2rem] space-y-4 px-2 py-3 sm:px-6">
          <ErrorText error={view.error ?? adopt.error} />
          <p className="rounded-md bg-slate-100 px-3 py-2 text-xs text-slate-600 dark:bg-raised dark:text-muted">Conversación iniciada en {providerName}. Se muestra en solo lectura; al continuarla en Dory, el agente retoma la misma sesión en su carpeta.</p>
          {view.data && <Messages threadId="" messages={view.data.messages} running={false} />}
        </div>
      </div>
    </div>
  );
}
