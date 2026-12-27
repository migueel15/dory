import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { useShortcuts } from "../../components/shortcuts";
import { formatChord } from "../composer/dictation-shortcut";
import { ContextMenu } from "../../components/context-menu";
import { ResizeHandle } from "../../components/resize-handle";
import { Browser, CaretLeft, CaretRight, ChatsCircle, ClipboardText, DeviceMobile, FileText, FolderOpen, GitDiff, Plus, SidebarSimple, TerminalWindow, X } from "@phosphor-icons/react";
import { Icon } from "../../components/icon";
import { useHasUnseen } from "../../lib/terminal/activity";
import { useHasDirtyFiles } from "../../lib/files/buffers";
import { events } from "../../lib/store";
import { storage, storageKeys } from "../../lib/storage";
import { hasWindowClose } from "../../lib/window-close";

// A thread's side panel holds tabs of objects related to the thread: its
// changes and the plan of its task; new kinds join TAB_KINDS.
export type TabKind = "reference" | "diff" | "plan" | "artifacts" | "files" | "device" | "browser" | "terminal" | "side";
export const TAB_KINDS: Record<TabKind, { label: string; icon: ReactNode }> = {
  reference: { label: "Vista previa", icon: <Icon icon={FileText} className="size-4" /> },
  diff: { label: "Cambios", icon: <Icon icon={GitDiff} className="size-4" /> },
  plan: { label: "Plan", icon: <Icon icon={ClipboardText} className="size-4" /> },
  artifacts: { label: "Artefactos", icon: <Icon icon={FileText} className="size-4" /> },
  files: { label: "Archivos", icon: <Icon icon={FolderOpen} className="size-4" /> },
  device: { label: "Dispositivo", icon: <Icon icon={DeviceMobile} className="size-4" /> },
  browser: { label: "Navegador", icon: <Icon icon={Browser} className="size-4" /> },
  terminal: { label: "Terminal", icon: <Icon icon={TerminalWindow} className="size-4" /> },
  side: { label: "Chat lateral", icon: <Icon icon={ChatsCircle} className="size-4" /> },
};

// A tab is a kind ("diff", "plan") or, for the kinds that allow several,
// "kind:<id>"; per-tab data (a custom name, the chosen device) lives in meta.
export type TabMeta = { name?: string; serial?: string; floating?: boolean; terminal?: string; artifact?: string; full?: boolean; page?: number; visiblePages?: number[] };
type State = { open: boolean; tabs: string[]; active: string | null; meta: Record<string, TabMeta> };
const empty: State = { open: false, tabs: [], active: null, meta: {} };
export const kindOf = (key: string) => key.split(":")[0] as TabKind;
const MULTIPLE: TabKind[] = ["device", "terminal"];
// Kinds whose view stays mounted while another tab is in front: a terminal keeps its screen and files keep their buffers.
const KEEP_MOUNTED: TabKind[] = ["terminal", "files", "reference"];
const read = (key: string): State => {
  try { const v = JSON.parse(storage.get(key) ?? "null"); return v && Array.isArray(v.tabs) ? { ...empty, ...v, tabs: v.tabs.filter((k: string) => kindOf(k) in TAB_KINDS) } : empty; } catch { return empty; }
};

// showPanelTab opens the side panel of a thread on a tab from anywhere in the
// interface, whether or not the thread is on screen.
export function showPanelTab(threadId: string, kind: TabKind, meta?: TabMeta) {
  const key = storageKeys.threadPanel(threadId);
  const s = read(key);
  const next: State = { ...s, open: true, tabs: s.tabs.includes(kind) ? s.tabs : [...s.tabs, kind], active: kind, meta: meta ? { ...s.meta, [kind]: meta } : s.meta };
  try { storage.set(key, JSON.stringify(next)); } catch { /* per-viewer only */ }
  events.panelChanged.emit(key);
}

// showSideTab opens a conversation of another thread (a side chat or a
// subagent) as a tab of the panel of threadId; the same one reuses its tab.
export function showSideTab(threadId: string, conversation: string) {
  const key = storageKeys.threadPanel(threadId);
  const s = read(key);
  const tab = `side:${conversation}`;
  try { storage.set(key, JSON.stringify({ ...s, open: true, tabs: s.tabs.includes(tab) ? s.tabs : [...s.tabs, tab], active: tab })); } catch { /* per-viewer only */ }
  events.panelChanged.emit(key);
}

// activeSideTab is the conversation in front in the panel of a thread, if any.
export function activeSideTab(threadId: string) {
  const active = read(storageKeys.threadPanel(threadId)).active;
  return active?.startsWith("side:") ? active.slice("side:".length) : undefined;
}

// useSidePanel keeps, per thread and in this browser, whether the panel is
// open, which tabs it has and which one is in front.
export function useSidePanel(threadId: string) {
  const key = storageKeys.threadPanel(threadId);
  const [s, setS] = useState(() => read(key));
  useEffect(() => setS(read(key)), [key]);
  useEffect(() => {
    return events.panelChanged.on((k) => { if (k === key) setS(read(key)); });
  }, [key]);
  // Updates apply to the latest state, so several in one event do not overwrite each other.
  const update = (f: (s: State) => State) => setS((prev) => { const next = f(prev); try { storage.set(key, JSON.stringify(next)); } catch { /* per-viewer only */ } return next; });
  return {
    ...s,
    toggle: () => update((s) => ({ ...s, open: !s.open })),
    setOpen: (open: boolean) => update((s) => (s.open === open ? s : { ...s, open })),
    // show opens the panel on a tab, adding it when the thread has none of that kind;
    // kinds that allow several always get a new tab.
    show: (kind: TabKind, meta?: TabMeta) => {
      const tab = MULTIPLE.includes(kind) ? `${kind}:${Math.random().toString(36).slice(2, 8)}` : kind;
      update((s) => ({ ...s, open: true, tabs: s.tabs.includes(tab) ? s.tabs : [...s.tabs, tab], active: tab, meta: meta ? { ...s.meta, [tab]: meta } : s.meta }));
    },
    focus: (tab: string) => update((s) => ({ ...s, active: tab, open: true })),
    reorder: (from: string, to: string) => update((s) => {
      if (from === to) return s;
      const fromIndex = s.tabs.indexOf(from);
      const toIndex = s.tabs.indexOf(to);
      if (fromIndex === -1 || toIndex === -1) return s;
      const tabs = [...s.tabs];
      tabs.splice(fromIndex, 1);
      tabs.splice(toIndex, 0, from);
      return { ...s, tabs };
    }),
    setMeta: (tab: string, meta: TabMeta) => update((s) => ({ ...s, meta: { ...s.meta, [tab]: { ...s.meta[tab], ...meta } } })),
    label: (tab: string) => s.meta[tab]?.name || TAB_KINDS[kindOf(tab)].label,
    close: (tab: string) => update((s) => {
      const tabs = s.tabs.filter((k) => k !== tab);
      const { [tab]: _, ...meta } = s.meta;
      // Closing the last tab closes the panel too.
      return { ...s, open: tabs.length > 0 && s.open, tabs, meta, active: s.active === tab ? tabs[tabs.length - 1] ?? null : s.active };
    }),
  };
}
export type SidePanelState = ReturnType<typeof useSidePanel>;

export function SidePanelToggle({ panel }: { panel: SidePanelState }) {
  const getShortcut = useShortcuts();
  return (
    <button type="button" onClick={panel.toggle} title={`${panel.open ? "Cerrar el panel lateral" : "Abrir el panel lateral"} (${formatChord(getShortcut("thread-panel"))})`} aria-label="Panel lateral" aria-pressed={panel.open}
      className={`grid size-8 place-items-center rounded-md text-slate-600 transition-[background-color,transform] duration-150 hover:bg-slate-100 active:scale-95 dark:text-text-secondary dark:hover:bg-raised ${panel.open ? "bg-slate-100 dark:bg-raised" : ""}`}>
      <Icon icon={SidebarSimple} className="size-4 -scale-x-100" />
    </button>
  );
}

// SidePanel draws the tabs and the active one; with no tabs it offers what
// can be created.
// Below lg it covers the thread instead; progress, while a swipe moves it, is
// how far it is open (0 to 1).
export function SidePanel({ panel, threadId, render, available, onRename, onCloseTab, onPick, tabLabel, hints, progress = null }: { panel: SidePanelState; threadId: string; render: (tab: string) => ReactNode; available: TabKind[]; onRename?: (tab: string, name: string) => boolean; onCloseTab?: (tab: string) => void;
  // onPick takes over opening a kind that needs more than a tab.
  onPick?: (kind: TabKind) => boolean; tabLabel?: (tab: string) => ReactNode; hints?: Partial<Record<TabKind, string>>; progress?: number | null }) {
  const aside = useRef<HTMLElement>(null);
  // The content mounts on first open and then stays, so closing slides it out.
  const [opened, setOpened] = useState(panel.open);
  useEffect(() => { if (panel.open || progress !== null) setOpened(true); }, [panel.open, progress]);
  const shown = panel.open || progress !== null;
  // The threads view caps its list width under an open panel by reading this
  // mark on its container instead of a :has() selector.
  useEffect(() => {
    const group = aside.current?.closest(".group\\/threads");
    if (!group) return;
    group.toggleAttribute("data-side-panel-open", shown);
    return () => group.removeAttribute("data-side-panel-open");
  }, [shown]);
  const mobileX = progress !== null ? `${(1 - progress) * 100}%` : panel.open ? "0%" : "100%";
  const [preferredWidth, setPreferredWidth] = useState(() => { try { return Number(storage.get(storageKeys.panelWidth)) || 560; } catch { return 560; } });
  // Observe the flex parent, not the panel itself, so resizing the panel does
  // not feed back into its own limit.
  const [parentWidth, setParentWidth] = useState(0);
  useLayoutEffect(() => {
    const parent = aside.current?.parentElement;
    if (!parent) return;
    const update = () => setParentWidth(parent.clientWidth);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(parent);
    return () => observer.disconnect();
  }, []);
  const panelMin = 320;
  const panelMax = parentWidth > 0 ? Math.max(panelMin, parentWidth - 320) : null;
  const width = panelMax !== null
    ? Math.min(Math.max(preferredWidth, panelMin), panelMax)
    : Math.max(preferredWidth, panelMin);
  const resizePanel = (next: number) => {
    if (next === width && preferredWidth > width) return;
    setPreferredWidth(next);
  };
  // Dragging updates the preferred width on every pixel, but the stored one
  // waits until the drag settles, so a single drag does not write hundreds of
  // times; clips from the window size or zoom are never stored.
  useEffect(() => {
    const t = window.setTimeout(() => { try { storage.set(storageKeys.panelWidth, String(preferredWidth)); } catch { /* per-viewer only */ } }, 250);
    return () => window.clearTimeout(t);
  }, [preferredWidth]);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  // Every kind is listed; the ones this thread cannot open (no changes, no task) show dimmed.
  const kinds = (Object.keys(TAB_KINDS) as TabKind[]).filter((k) => k !== "reference");
  const pick = (kind: TabKind) => { setMenu(null); if (!onPick?.(kind)) panel.show(kind); };
  const [renaming, setRenaming] = useState<string | null>(null);
  const [drag, setDrag] = useState<{ tab: string; offset: number } | null>(null);
  const dragRef = useRef<{ tab: string; startX: number; grabOffset: number; tabWidth: number; lastClientX: number; active: boolean } | null>(null);
  const prevTabLeftsRef = useRef<Map<string, number>>(new Map());
  const suppressClickRef = useRef(false);
  const tabsOrderRef = useRef(panel.tabs);
  tabsOrderRef.current = panel.tabs;
  const content = useRef<HTMLDivElement>(null);
  const tabsRef = useRef<HTMLDivElement>(null);
  const [tabsScroll, setTabsScroll] = useState({ left: false, right: false });
  const syncTabsScroll = () => {
    const el = tabsRef.current;
    if (!el) { setTabsScroll((s) => (s.left || s.right ? { left: false, right: false } : s)); return; }
    const left = el.scrollLeft > 1;
    const right = el.scrollLeft + el.clientWidth < el.scrollWidth - 1;
    setTabsScroll((s) => (s.left === left && s.right === right ? s : { left, right }));
  };
  useLayoutEffect(() => {
    const el = tabsRef.current;
    syncTabsScroll();
    if (!el) return;
    const observer = new ResizeObserver(syncTabsScroll);
    observer.observe(el);
    return () => observer.disconnect();
  }, [panel.tabs.length, width, shown]);
  const hasTabsScroll = tabsScroll.left || tabsScroll.right;
  useLayoutEffect(() => {
    const scrollActiveIntoView = () => {
      const el = tabsRef.current;
      if (!el || !panel.active) return;
      const tabEl = el.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')?.parentElement;
      if (tabEl) {
        const er = el.getBoundingClientRect();
        const tr = tabEl.getBoundingClientRect();
        if (tr.right > er.right) el.scrollLeft += tr.right - er.right;
        else if (tr.left < er.left) el.scrollLeft -= er.left - tr.left;
      }
      syncTabsScroll();
    };
    scrollActiveIntoView();
    const raf = window.requestAnimationFrame(scrollActiveIntoView);
    return () => window.cancelAnimationFrame(raf);
  }, [panel.active, panel.tabs.length, hasTabsScroll]);
  const scrollTabs = (dir: -1 | 1) => {
    tabsRef.current?.scrollBy({ left: dir * 160, behavior: "smooth" });
  };
  const computeDragOffset = (tabKey: string, clientX: number, grabOffset: number, tabWidth: number) => {
    const container = tabsRef.current;
    if (!container) return null;
    const tabEl = container.querySelector<HTMLElement>(`[data-tab-key="${CSS.escape(tabKey)}"]`);
    if (!tabEl) return null;
    const containerRect = container.getBoundingClientRect();
    const layoutLeft = containerRect.left - container.scrollLeft + tabEl.offsetLeft;
    const visualLeft = Math.min(Math.max(clientX - grabOffset, containerRect.left), Math.max(containerRect.left, containerRect.right - tabWidth));
    return { offset: visualLeft - layoutLeft, visualLeft };
  };
  useLayoutEffect(() => {
    const container = tabsRef.current;
    if (container && prevTabLeftsRef.current.size > 0) {
      for (const [key, prevLeft] of prevTabLeftsRef.current) {
        const el = container.querySelector<HTMLElement>(`[data-tab-key="${CSS.escape(key)}"]`);
        if (!el) continue;
        el.style.transition = "none";
        el.style.transform = "";
        const delta = prevLeft - el.getBoundingClientRect().left;
        if (Math.abs(delta) > 0.5) {
          el.style.transform = `translateX(${delta}px)`;
          void el.offsetWidth;
          el.style.transition = "transform 180ms cubic-bezier(0.22, 1, 0.36, 1)";
          el.style.transform = "";
        }
      }
      prevTabLeftsRef.current.clear();
    }
    const d = dragRef.current;
    if (!d?.active) return;
    const next = computeDragOffset(d.tab, d.lastClientX, d.grabOffset, d.tabWidth);
    if (next) setDrag((prev) => (prev && prev.tab === d.tab && Math.abs(prev.offset - next.offset) < 0.5 ? prev : { tab: d.tab, offset: next.offset }));
  }, [panel.tabs]);
  const startTabDrag = (k: string, e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || renaming === k) return;
    if ((e.target as HTMLElement).closest("[data-close-tab]")) return;
    const rect = e.currentTarget.getBoundingClientRect();
    dragRef.current = { tab: k, startX: e.clientX, grabOffset: e.clientX - rect.left, tabWidth: rect.width, lastClientX: e.clientX, active: false };
    const onMove = (ev: PointerEvent) => {
      const d = dragRef.current;
      if (!d) return;
      d.lastClientX = ev.clientX;
      if (!d.active) {
        if (Math.abs(ev.clientX - d.startX) < 4) return;
        d.active = true;
        suppressClickRef.current = true;
        window.getSelection()?.removeAllRanges();
      }
      const pos = computeDragOffset(d.tab, ev.clientX, d.grabOffset, d.tabWidth);
      if (!pos) return;
      setDrag({ tab: d.tab, offset: pos.offset });
      const container = tabsRef.current;
      if (!container) return;
      const order = tabsOrderRef.current;
      const from = order.indexOf(d.tab);
      if (from === -1) return;
      const containerRect = container.getBoundingClientRect();
      for (let i = 0; i < order.length; i++) {
        const other = order[i];
        if (other === d.tab) continue;
        const otherEl = container.querySelector<HTMLElement>(`[data-tab-key="${CSS.escape(other)}"]`);
        if (!otherEl) continue;
        const otherLayoutLeft = containerRect.left - container.scrollLeft + otherEl.offsetLeft;
        const mid = otherLayoutLeft + otherEl.offsetWidth / 2;
        if ((from < i && ev.clientX > mid) || (from > i && ev.clientX < mid)) {
          prevTabLeftsRef.current.clear();
          for (const key of order) {
            if (key === d.tab) continue;
            const el = container.querySelector<HTMLElement>(`[data-tab-key="${CSS.escape(key)}"]`);
            if (el) prevTabLeftsRef.current.set(key, el.getBoundingClientRect().left);
          }
          panel.reorder(d.tab, other);
          break;
        }
      }
    };
    const onUp = () => {
      const wasActive = dragRef.current?.active ?? false;
      dragRef.current = null;
      setDrag(null);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      if (wasActive) window.setTimeout(() => { suppressClickRef.current = false; }, 0);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  };
  // The view under the pointer takes the keyboard without a click; each view says what it focuses
  // with data-panel-focus, and one that says nothing gets the container, so keys scroll it.
  // Nothing moves while a menu, a dialog, a field or a text selection is in use.
  const focusView = (e: React.PointerEvent) => {
    if (e.buttons !== 0 || document.querySelector('[role="menu"], dialog[open]')) return;
    const at = document.activeElement as HTMLElement | null;
    // A field in use (renaming a tab, say) keeps the focus; neither the terminal's own input nor the message box does.
    if (at && /^(INPUT|TEXTAREA|SELECT)$/.test(at.tagName) && !at.hasAttribute("data-panel-focus") && at.getAttribute("aria-label") !== "Mensaje") return;
    if (at?.isContentEditable && !aside.current?.contains(at)) return;
    const sel = window.getSelection();
    if (sel && !sel.isCollapsed && !aside.current?.contains(sel.anchorNode)) return;
    const view = content.current?.querySelector<HTMLElement>("[data-view-active]");
    const target = view?.querySelector<HTMLElement>("[data-panel-focus]") ?? content.current;
    if (target && target !== at) target.focus({ preventScroll: true });
  };
  return (
    // As on main: always mounted, its width slides between 0 and a fixed
    // pixel width while the content stays pinned right at full width, so it
    // enters from the right edge and the chat slides aside.
    <aside ref={aside} aria-label="Panel lateral" aria-hidden={!shown} inert={!shown} data-side-panel-open={shown ? "" : undefined}
      className={`flex min-h-0 overflow-hidden max-lg:absolute max-lg:inset-0 max-lg:z-[25] max-lg:bg-slate-50 max-lg:dark:bg-canvas max-lg:translate-x-[var(--mobile-x)] ${progress !== null ? "max-lg:!transition-none" : "max-lg:transition-transform max-lg:duration-[260ms] max-lg:ease-[cubic-bezier(0.22,1,0.36,1)]"} lg:-mt-2 lg:shrink-0 lg:transition-[width] lg:duration-[260ms] lg:ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none ${panel.open ? "lg:w-[var(--panel-w)]" : "lg:w-0"}`}
      style={{ "--panel-w": `${width}px`, "--mobile-x": mobileX } as CSSProperties}>
      <div className="ml-auto flex min-h-0 w-full shrink-0 [contain:layout_paint] lg:w-[var(--panel-w)]">
      <div className="hidden lg:contents"><ResizeHandle panel={aside} width={width} onResize={resizePanel} min={panelMin} rest={320} max={panelMax ?? undefined} /></div>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col border-l border-slate-200 dark:border-border">
      <div role="tablist" className={`flex h-10 shrink-0 items-center gap-1 border-b border-slate-200 px-2 pb-2 dark:border-border ${hasWindowClose ? "pr-28 sm:pr-32" : "pr-10 sm:pr-14"}`}>
        {/* Many tabs scroll sideways instead of squeezing each other or pushing + out. */}
        {panel.tabs.length > 0 && (
        <div ref={tabsRef} onScroll={syncTabsScroll} className="relative flex min-w-0 items-center gap-1 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        {panel.tabs.map((k) => (
          <div key={k} data-tab-key={k}
            onPointerDown={(e) => startTabDrag(k, e)}
            onClickCapture={(e) => { if (suppressClickRef.current) { e.stopPropagation(); e.preventDefault(); suppressClickRef.current = false; } }}
            onMouseDown={(e) => { if (e.button === 1) e.preventDefault(); }}
            onAuxClick={(e) => { if (e.button === 1) { e.preventDefault(); onCloseTab?.(k); panel.close(k); } }}
            style={drag?.tab === k ? { transform: `translateX(${drag.offset}px)` } : undefined}
            className={`group flex shrink-0 select-none items-center rounded-md text-sm ${drag?.tab === k ? "relative z-10 cursor-grabbing" : ""} ${panel.active === k ? "bg-slate-100 font-medium dark:bg-raised" : "text-slate-500 hover:bg-slate-50 dark:text-muted dark:hover:bg-raised/60"}`}>
            {renaming === k ? (
              <input autoFocus defaultValue={panel.label(k)} aria-label="Nombre de la pestaña" className="mx-1 w-28 rounded bg-white px-1.5 py-0.5 text-sm outline-none ring-1 ring-slate-300 dark:bg-surface dark:ring-border-strong"
                onBlur={(e) => { const name = e.target.value.trim(); if (name && !onRename?.(k, name)) panel.setMeta(k, { name }); setRenaming(null); }}
                onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); if (e.key === "Escape") setRenaming(null); }} />
            ) : (
              <button type="button" role="tab" aria-selected={panel.active === k} onClick={() => panel.focus(k)} onDoubleClick={() => MULTIPLE.includes(kindOf(k)) && setRenaming(k)} className="flex min-w-0 items-center gap-1.5 py-1 pl-2.5 pr-1">{TAB_KINDS[kindOf(k)].icon}<span className="max-w-[12rem] truncate">{tabLabel?.(k) ?? panel.label(k)}</span>{kindOf(k) === "terminal" && <Unseen threadId={threadId} tab={k} />}{kindOf(k) === "files" && <DirtyFilesDot threadId={threadId} />}</button>
            )}
            <button type="button" data-close-tab onClick={() => { onCloseTab?.(k); panel.close(k); }} aria-label={`Cerrar ${panel.label(k)}`} className="mr-1 grid size-5 place-items-center opacity-60 hover:opacity-100 [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover:opacity-60 [@media(hover:hover)]:group-focus-within:opacity-60 [@media(hover:hover)]:hover:opacity-100"><Icon icon={X} className="size-3" /></button>
          </div>
        ))}
        </div>
        )}
        <button type="button" aria-label="Abrir una pestaña" title="Abrir una pestaña" aria-haspopup="menu" aria-expanded={!!menu}
          onPointerDown={(e) => { if (menu) e.stopPropagation(); }}
          onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); setMenu(menu ? null : { x: r.left, y: r.bottom + 4 }); }}
          className="grid size-7 shrink-0 place-items-center rounded-md text-slate-500 hover:bg-slate-100 hover:text-slate-900 dark:text-muted dark:hover:bg-raised dark:hover:text-white"><Icon icon={Plus} className="size-4" /></button>
        {(tabsScroll.left || tabsScroll.right) && (
          <div className="flex shrink-0 items-center">
            <button type="button" disabled={!tabsScroll.left} onClick={() => scrollTabs(-1)} aria-label="Desplazar pestañas a la izquierda" title="Desplazar pestañas a la izquierda"
              className="grid size-7 place-items-center rounded-md text-slate-500 hover:bg-slate-100 hover:text-slate-900 disabled:pointer-events-none disabled:opacity-30 dark:text-muted dark:hover:bg-raised dark:hover:text-white"><Icon icon={CaretLeft} className="size-3.5" /></button>
            <button type="button" disabled={!tabsScroll.right} onClick={() => scrollTabs(1)} aria-label="Desplazar pestañas a la derecha" title="Desplazar pestañas a la derecha"
              className="grid size-7 place-items-center rounded-md text-slate-500 hover:bg-slate-100 hover:text-slate-900 disabled:pointer-events-none disabled:opacity-30 dark:text-muted dark:hover:bg-raised dark:hover:text-white"><Icon icon={CaretRight} className="size-3.5" /></button>
          </div>
        )}
      </div>
      <div ref={content} tabIndex={-1} onPointerEnter={focusView} className="min-h-0 flex-1 overflow-auto outline-none">
        {!opened ? null : panel.tabs.filter((k) => KEEP_MOUNTED.includes(kindOf(k))).map((k) => (
          <div key={k} data-view-active={panel.active === k || undefined} className={panel.active === k ? "h-full" : "hidden"}>{render(k)}</div>
        ))}
        {!opened ? null : panel.active && KEEP_MOUNTED.includes(kindOf(panel.active)) ? null : panel.active ? <div data-view-active className="h-full">{render(panel.active)}</div> : (
          <div className="grid h-full place-items-center p-6">
            <div className="w-56">
              <p className="mb-2 text-center text-sm font-medium">Abrir una pestaña</p>
              <div className="space-y-0.5">{kinds.map((k) => <KindRow key={k} kind={k} enabled={available.includes(k)} hint={hints?.[k]} onPick={() => pick(k)} />)}</div>
            </div>
          </div>
        )}
      </div>
      </div>
      </div>
      {menu && <ContextMenu x={menu.x} y={menu.y} label="Abrir una pestaña" onClose={() => setMenu(null)}
        actions={kinds.map((k) => ({ label: TAB_KINDS[k].label, content: <KindRow kind={k} enabled={available.includes(k)} hint={hints?.[k]} onPick={() => pick(k)} menu /> }))} />}
    </aside>
  );
}

// Unseen is the dot of a tab whose terminal printed something nobody looked at.
function Unseen({ threadId, tab }: { threadId: string; tab: string }) {
  return useHasUnseen(threadId, tab) ? <span aria-label="Salida nueva" className="size-1.5 rounded-full bg-accent" /> : null;
}

// DirtyFilesDot is the dot of the Files tab when at least one buffer has unsaved edits.
function DirtyFilesDot({ threadId }: { threadId: string }) {
  return useHasDirtyFiles(threadId) ? <span aria-label="Cambios sin guardar" className="size-1.5 rounded-full bg-amber-500" /> : null;
}

// KindRow is one thing the panel can open: its icon and name, dimmed when this thread cannot open it.
function KindRow({ kind, enabled, hint, onPick, menu = false }: { kind: TabKind; enabled: boolean; hint?: string; onPick: () => void; menu?: boolean }) {
  return (
    <button type="button" role={menu ? "menuitem" : undefined} disabled={!enabled} title={enabled ? undefined : hint} onClick={onPick}
      className="flex w-full items-center gap-2.5 rounded-md px-3 py-2 text-left text-sm hover:bg-slate-100 focus:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent dark:hover:bg-raised dark:focus:bg-raised dark:disabled:hover:bg-transparent">
      {TAB_KINDS[kind].icon}{TAB_KINDS[kind].label}
    </button>
  );
}
