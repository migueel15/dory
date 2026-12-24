import { useEffect, useRef, useState, type KeyboardEvent, type RefObject, type ReactNode, type MouseEvent, type PointerEvent, type WheelEvent } from "react";
import { ArrowClockwise, ArrowLeft, ArrowRight, Browser, Desktop, DeviceMobile, HandPointing, Plus, Robot, X } from "@phosphor-icons/react";
import { Icon } from "../../components/icon";
import { useQueryClient } from "@tanstack/react-query";
import { req } from "../../api/client";
import { qk } from "../../api/queries/keys";
import { ZoneCommentButton, ZoneCommentLayer, type ZoneCommentSubmission } from "../../components/zone-comment";
import { captureImageZone, type NormalizedRect } from "../../lib/zone-capture";
import { submitZoneComment } from "../chat/zone-comment-submit";
import { showPanelTab } from "./side-panel";

// The browser of a thread lives on the node of the thread (internal/browser).
// In the desktop app the active tab is a native view the node drives through
// this panel; while the agent is in a turn, or without the desktop app, the
// panel shows the node's headless page as a screencast.
export type BrowserTab = { id: string; url: string; title: string; position: number; active: boolean; backend: "" | "node" | "desktop" };
type BrowserState = { tabs: BrowserTab[]; user_control: boolean; view_width: number };
type Frame = { tab: string; src: string; w: number; h: number };

const desktop = () => window.doryDesktop?.browser;
// A tab that has not gone anywhere yet.
const BLANK = "about:blank";
const isBlank = (t: BrowserTab) => t.url === BLANK;
const wsURL = (path: string) => `${location.protocol === "https:" ? "wss:" : "ws:"}//${location.host}/api${path}`;

// openInThreadBrowser opens url in a new tab of the thread's browser and
// brings the side panel to it.
export async function openInThreadBrowser(threadId: string, url: string) {
  showPanelTab(threadId, "browser");
  try {
    await req("POST", `/threads/${threadId}/browser/tabs`, { url });
  } catch {
    window.open(url, "_blank", "noreferrer");
  }
}

// The desktop app reaches the loopback ports of a remote node through a
// tunnel: each local connection becomes a WebSocket to that node.
const tunnelThreads = new Map<number, string>();
let tunnelsReady = false;
function setupTunnels() {
  const b = desktop();
  if (!b || tunnelsReady) return;
  tunnelsReady = true;
  const conns = new Map<number, { ws: WebSocket; queue: Uint8Array[] }>();
  b.onTunnelOpen((id, port) => {
    const thread = tunnelThreads.get(port);
    if (!thread) { b.tunnelEnd(id); return; }
    const ws = new WebSocket(wsURL(`/threads/${thread}/browser/tunnel?port=${port}`));
    ws.binaryType = "arraybuffer";
    const c = { ws, queue: [] as Uint8Array[] };
    conns.set(id, c);
    ws.onopen = () => { for (const d of c.queue) ws.send(d); c.queue = []; };
    ws.onmessage = (e) => b.tunnelWrite(id, e.data as ArrayBuffer);
    ws.onclose = () => { conns.delete(id); b.tunnelEnd(id); };
  });
  b.onTunnelData((id, data) => {
    const c = conns.get(id);
    if (!c) return;
    if (c.ws.readyState === WebSocket.OPEN) c.ws.send(data); else c.queue.push(data);
  });
  b.onTunnelClose((id) => { conns.get(id)?.ws.close(); conns.delete(id); });
}

function loopbackPort(url: string): number | null {
  try {
    const u = new URL(url);
    if (!["localhost", "127.0.0.1", "[::1]"].includes(u.hostname)) return null;
    return Number(u.port) || (u.protocol === "https:" ? 443 : 80);
  } catch { return null; }
}

const OVERLAY_SELECTOR = 'dialog[open],[role=dialog],[role=alertdialog],[role=menu],[role=listbox],[data-radix-popper-content-wrapper]';

function overlayCoversBrowser(box: { x: number; y: number; width: number; height: number }) {
  return Array.from(document.querySelectorAll(OVERLAY_SELECTOR)).some((overlay) => {
    const bounds = overlay.getBoundingClientRect();
    if (!bounds.width || !bounds.height || getComputedStyle(overlay).visibility !== "visible") return false;
    return overlay.matches(':modal,[aria-modal="true"]') ||
      (bounds.left < box.x + box.width && bounds.right > box.x &&
        bounds.top < box.y + box.height && bounds.bottom > box.y);
  });
}

function viewBox(el: HTMLElement) {
  const r = el.getBoundingClientRect();
  const clip = el.closest("aside")?.getBoundingClientRect() ?? r;
  // Use ceil/floor so the native WebContentsView stays strictly inside the
  // container and never paints over the 1px border of the side panel or toolbar.
  const x = Math.ceil(Math.max(r.left, clip.left));
  const y = Math.ceil(Math.max(r.top, clip.top));
  const right = Math.floor(Math.min(r.right, clip.right));
  const bottom = Math.floor(Math.min(r.bottom, clip.bottom));
  return { x, y, width: Math.max(0, right - x), height: Math.max(0, bottom - y) };
}

export function BrowserPanel({ threadId, remote, keyboard, compact = false, children }: { children: ReactNode; keyboard: RefObject<HTMLTextAreaElement | null>; threadId: string; remote: boolean; compact?: boolean }) {
  const qc = useQueryClient();
  const [state, setState] = useState<BrowserState>({ tabs: [], user_control: false, view_width: 0 });
  const [preview, setPreview] = useState<{ tab: string; src: string; w: number; h: number } | null>(null);
  const [frame, setFrame] = useState<Frame | null>(null);
  const [zoneComment, setZoneComment] = useState(false);
  const zoneCommentRef = useRef(false);
  zoneCommentRef.current = zoneComment;
  const [agentAt, setAgentAt] = useState<{ tab: string; at: number } | null>(null);
  const [error, setError] = useState("");
  const [attached, setAttached] = useState<string | null>(null);
  const nativeView = useRef<{ tab: string; shown: boolean } | null>(null);
  const [connected, setConnected] = useState(false);
  const ws = useRef<WebSocket | null>(null);
  const view = useRef<HTMLDivElement>(null);
  const active = state.tabs.find((t) => t.active) ?? null;
  const activeRef = useRef(active);
  activeRef.current = active;
  const send = (m: Record<string, unknown>) => { if (ws.current?.readyState === WebSocket.OPEN) ws.current.send(JSON.stringify(m)); };
  const newTab = () => send({ t: "open", url: BLANK, new: true });
  const size = () => { const r = view.current?.getBoundingClientRect(); return { width: Math.round(r?.width ?? 0), height: Math.round(r?.height ?? 0), scale: window.devicePixelRatio || 1 }; };
  // Native views of tabs left behind stay parked with their page, so coming
  // back to a tab keeps its scroll and state; they close with their tab.
  const parked = useRef(new Set<string>());
  const dropView = (tab: string) => { parked.current.delete(tab); void desktop()?.hide(tab); };
  const releaseView = (tab?: string, drop = false) => {
    const current = nativeView.current;
    if (!current || (tab !== undefined && current.tab !== tab)) return;
    nativeView.current = null;
    setAttached(null);
    if (!current.shown) return;
    const b = desktop();
    if (drop || !b?.park) { dropView(current.tab); send({ t: "release", tab: current.tab }); return; }
    parked.current.add(current.tab);
    send({ t: "visibility", tab: current.tab, visible: false, width: 0, height: 0 });
    void b.park(current.tab);
  };
  const dropAll = () => { releaseView(undefined, true); for (const tab of [...parked.current]) dropView(tab); };

  useEffect(() => {
    const b = desktop();
    if (b) setupTunnels();
    let closed = false;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const offs: (() => void)[] = [];
    const connect = () => {
      const s = new WebSocket(wsURL(`/threads/${threadId}/browser/ws${b ? "?desktop=1" : ""}`));
      ws.current = s;
      s.onopen = () => setConnected(true);
      s.onclose = () => {
        if (closed) return;
        setConnected(false);
        dropAll();
        retry = setTimeout(connect, 2000);
      };
      s.onmessage = async (e) => {
        if (closed) return;
        const m = JSON.parse(e.data as string);
        switch (m.t) {
          case "state": {
            const st = m.state as BrowserState;
            const ids = new Set(st.tabs.map((t) => t.id));
            for (const tab of [...parked.current]) if (!ids.has(tab)) dropView(tab);
            setState(st);
            break;
          }
          case "frame": setFrame({ tab: m.tab, src: `data:image/jpeg;base64,${m.data}`, w: m.w, h: m.h }); break;
          case "agent": setAgentAt({ tab: m.tab, at: Date.now() }); break;
          case "error": setError(m.message); setTimeout(() => setError(""), 5000); break;
          case "attach": {
            if (!b || !view.current) return;
            if (nativeView.current?.tab !== m.tab) releaseView();
            const attachment = { tab: m.tab, shown: nativeView.current?.shown ?? false };
            parked.current.delete(m.tab);
            nativeView.current = attachment;
            const port = loopbackPort(m.url);
            if (remote && port) {
              tunnelThreads.set(port, threadId);
              const listening = await b.tunnelListen(port);
              if (nativeView.current !== attachment) return;
              if (!listening) setError(`El puerto ${port} ya está en uso en este equipo; se muestra lo que hay en él.`);
            }
            if (!view.current) return;
            // Record ownership before sending show so cleanup can queue hide behind it.
            attachment.shown = true;
            await b.show(m.tab, m.url, viewBox(view.current));
            if (nativeView.current !== attachment) return;
            setAttached(m.tab);
            setFrame(null);
            send({ t: "ready", tab: m.tab });
            break;
          }
          case "detach": releaseView(m.tab, true); dropView(m.tab); break;
          case "cdp":
            b?.cdp(m.tab, m.method, m.params)
              .then((result) => send({ t: "cdp_result", tab: m.tab, id: m.id, result }))
              .catch((err: Error) => send({ t: "cdp_result", tab: m.tab, id: m.id, error: err?.message || String(err) }));
            break;
        }
      };
    };
    connect();
    if (b) {
      offs.push(b.onEvent((tab, method, params) => send({ t: "cdp_event", tab, method, params })));
      offs.push(b.onOpen((_tab, url) => send({ t: "open", url, new: true })));
      offs.push(b.onGone((tab) => setAttached((t) => (t === tab ? null : t))));
    }
    return () => {
      closed = true;
      clearTimeout(retry);
      offs.forEach((f) => f());
      dropAll();
      ws.current?.close();
    };
  }, [threadId]); // eslint-disable-line react-hooks/exhaustive-deps

  // The panel shows the active tab; leaving it gives the tab back to the node.
  const activeId = active?.id;
  useEffect(() => {
    if (!activeId || !connected) return;
    setFrame(null);
    send({ t: "view", tab: activeId, ...size() });
    return () => {
      send({ t: "hide", tab: activeId });
      releaseView(activeId);
    };
  }, [activeId, connected]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const b = desktop();
    if (!b || !attached) return;
    let last = "";
    let raf = 0;
    let capture: "idle" | "pending" | "ready" = "idle";
    let disposed = false;
    const tick = () => {
      const el = view.current;
      if (el) {
        const box = viewBox(el);
        const panelVisible = !el.closest("[aria-hidden=true]") && box.width > 1 && box.height > 1 && document.visibilityState === "visible";
        const covered = panelVisible && (zoneCommentRef.current || overlayCoversBrowser(box));
        if (covered && capture === "idle") {
          capture = "pending";
          void b.cdp(attached, "Page.captureScreenshot", { format: "jpeg", quality: 92, fromSurface: true })
            .then(async (result) => {
              const image = new Image();
              image.src = `data:image/jpeg;base64,${(result as { data: string }).data}`;
              await image.decode();
              if (!disposed) setPreview({ tab: attached, src: image.src, w: image.naturalWidth, h: image.naturalHeight });
            })
            .catch(() => {})
            .finally(() => { capture = "ready"; });
        } else if (!covered && capture === "ready") {
          capture = "idle";
          setPreview(null);
        }
        const visible = panelVisible && (!covered || capture === "pending");
        const key = `${box.x},${box.y},${box.width},${box.height},${visible}`;
        if (key !== last) {
          last = key;
          void b.bounds(attached, box, visible);
          // The node separates real visibility from selection and engine: a
          // parked or zero-size view is not visible even if its tab is active.
          send({ t: "visibility", tab: attached, visible: visible && box.width > 0 && box.height > 0, width: box.width, height: box.height });
        }
      }
      raf = requestAnimationFrame(tick);
    };
    tick();
    return () => {
      disposed = true;
      cancelAnimationFrame(raf);
      setPreview(null);
    };
  }, [attached]);

  // A headless page follows the size of the panel.
  useEffect(() => {
    const el = view.current;
    if (!el || !activeId || attached) return;
    let t: ReturnType<typeof setTimeout> | undefined;
    const ro = new ResizeObserver(() => { clearTimeout(t); t = setTimeout(() => send({ t: "view", tab: activeId, ...size() }), 250); });
    ro.observe(el);
    return () => { ro.disconnect(); clearTimeout(t); };
  }, [activeId, attached]); // eslint-disable-line react-hooks/exhaustive-deps

  // Ctrl+T, Ctrl+W and Ctrl+L act on the browser, from the panel or its page.
  const urlInput = useRef<HTMLInputElement>(null);
  const shortcut = (key: string) => {
    const tab = activeRef.current;
    if (key === "t") newTab();
    else if (key === "w") { if (tab) send({ t: "close", tab: tab.id }); }
    else if (key === "l") { void desktop()?.focusUI?.(); setTimeout(() => urlInput.current?.focus(), 0); }
    else return false;
    return true;
  };
  useEffect(() => desktop()?.onKey?.((_tab, key) => { shortcut(key); }), []); // eslint-disable-line react-hooks/exhaustive-deps
  const onPanelKey = (e: KeyboardEvent) => {
    if (e.altKey || e.shiftKey || !(navigator.platform.startsWith("Mac") ? e.metaKey : e.ctrlKey)) return;
    if (shortcut(e.key.toLowerCase())) { e.preventDefault(); e.stopPropagation(); }
  };

  const [now, setNow] = useState(Date.now());
  useEffect(() => { if (!agentAt) return; const t = setTimeout(() => setNow(Date.now()), 4000); return () => clearTimeout(t); }, [agentAt]);
  const agentOn = (tab: string) => agentAt?.tab === tab && Math.max(now, Date.now()) - agentAt.at < 4000;

  const activeFrame = active && frame?.tab === active.id ? frame : null;
  const activePreview = active && preview?.tab === active.id ? preview : null;
  const isAttached = !!active && attached === active.id;
  const canZoneComment = !!active && (!!activeFrame || isAttached);
  const zoneSource = isAttached ? activePreview : activeFrame;

  useEffect(() => {
    if (!canZoneComment) setZoneComment(false);
  }, [canZoneComment, active?.id]);

  const captureZone = async (rect: NormalizedRect) => {
    if (!active || !zoneSource) throw new Error("No hay ninguna imagen disponible para capturar.");
    const { crop, context } = await captureImageZone(zoneSource.src, rect);
    return {
      crop,
      context,
      meta: {
        source: "navegador",
        label: isBlank(active) ? "Nueva pestaña" : active.title || active.url,
        detail: isBlank(active) ? undefined : active.url,
      },
    };
  };

  const handleZoneSubmit = async (submission: ZoneCommentSubmission) => {
    await submitZoneComment(threadId, submission);
    if (submission.mode === "send") {
      await qc.invalidateQueries({ queryKey: qk.thread(threadId) });
    }
  };

  return (
    <div className="flex h-full min-h-0 flex-col" onKeyDownCapture={onPanelKey}>
      <div className={`flex shrink-0 items-center justify-end gap-2 whitespace-nowrap px-2 text-xs ${compact ? "" : "border-b border-slate-200 dark:border-border"}`}>
        {!compact && <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto py-1">
          {state.tabs.map((t) => (
            <div key={t.id}
              onMouseDown={(e) => { if (e.button === 1) e.preventDefault(); }}
              onAuxClick={(e) => { if (e.button === 1) { e.preventDefault(); send({ t: "close", tab: t.id }); } }}
              className={`group flex max-w-48 shrink-0 items-center rounded-md text-xs ${t.active ? "bg-slate-100 font-medium dark:bg-raised" : "text-slate-500 hover:bg-slate-50 dark:text-muted dark:hover:bg-raised/60"}`}>
              <button type="button" onClick={() => send({ t: "activate", tab: t.id })} title={t.url} className="flex min-w-0 items-center gap-1.5 py-1 pl-2 pr-1 outline-none focus-visible:outline-none">
                {agentOn(t.id) ? <Icon icon={Robot} weight="fill" className="size-3.5 shrink-0 animate-pulse text-violet-500" aria-label="El agente está usando esta pestaña" /> : <Icon icon={Browser} className="size-3.5 shrink-0" />}
                <span className="truncate">{isBlank(t) ? "Nueva pestaña" : t.title || t.url}</span>
              </button>
              <button type="button" onClick={() => send({ t: "close", tab: t.id })} aria-label="Cerrar la pestaña" className="mr-1 grid size-4 place-items-center opacity-60 outline-none focus-visible:outline-none hover:opacity-100"><Icon icon={X} className="size-3" /></button>
            </div>
          ))}
          <button type="button" onClick={newTab} title="Nueva pestaña" aria-label="Nueva pestaña"
            className="grid size-6 shrink-0 place-items-center text-slate-500 outline-none focus-visible:outline-none hover:text-slate-900 dark:text-muted dark:hover:text-white"><Icon icon={Plus} className="size-3.5" /></button>
        </div>}
        {children}
      </div>
      {!compact && active && (
        <AddressBar
          tab={active}
          userControl={state.user_control}
          send={send}
          input={urlInput}
          zoneComment={zoneComment}
          canZoneComment={canZoneComment}
          onToggleZoneComment={() => setZoneComment((v) => !v)}
          viewWidth={state.view_width}
        />
      )}
      {error && <p className="shrink-0 bg-amber-50 px-3 py-1 text-xs text-amber-800 dark:bg-amber-950/40 dark:text-amber-200">{error}</p>}
      <div className={`flex min-h-0 flex-1 ${state.view_width > 0 ? "justify-center bg-slate-100 dark:bg-canvas" : ""}`}>
        <div ref={view} className="relative min-h-0 w-full bg-white dark:bg-[#1a1a1d]"
          style={state.view_width > 0 ? { width: `min(100%, ${state.view_width}px)` } : undefined}>
          {!active ? (
            <div className="grid h-full place-items-center p-6 text-center text-sm text-slate-500 dark:text-muted">
              <div className="space-y-2">
                <p>{connected ? "Este hilo no tiene pestañas abiertas." : "Conectando con el navegador del hilo…"}</p>
                {connected && <button type="button" onClick={newTab} className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 px-3 py-1.5 hover:bg-slate-50 dark:border-border dark:hover:bg-raised"><Icon icon={Plus} className="size-3.5" />Nueva pestaña</button>}
              </div>
            </div>
          ) : isAttached ? (
            activePreview ? (
              <div
                className="relative"
                style={{
                  width: `${activePreview.w / (window.devicePixelRatio || 1)}px`,
                  height: `${activePreview.h / (window.devicePixelRatio || 1)}px`,
                }}
              >
                <img
                  src={activePreview.src}
                  alt=""
                  className="pointer-events-none block h-full w-full"
                  draggable={false}
                />
                <ZoneCommentLayer
                  active={zoneComment}
                  sourceLabel="Navegador"
                  capture={captureZone}
                  onSubmit={handleZoneSubmit}
                  onCancel={() => setZoneComment(false)}
                />
              </div>
            ) : null
          ) : (
            <>
              <Screencast key={active.id} keyboard={keyboard} tab={active.id} frame={activeFrame} send={send} disabled={zoneComment} />
              <ZoneCommentLayer
                active={zoneComment}
                contentSize={activeFrame ? { w: activeFrame.w, h: activeFrame.h } : undefined}
                sourceLabel="Navegador"
                capture={captureZone}
                onSubmit={handleZoneSubmit}
                onCancel={() => setZoneComment(false)}
              />
            </>
          )}
        </div>
      </div>
    </div>
  );
}

function AddressBar({
  tab,
  userControl,
  send,
  input,
  zoneComment,
  canZoneComment,
  onToggleZoneComment,
  viewWidth,
}: {
  tab: BrowserTab;
  userControl: boolean;
  send: (m: Record<string, unknown>) => void;
  input: RefObject<HTMLInputElement | null>;
  zoneComment: boolean;
  canZoneComment: boolean;
  onToggleZoneComment: () => void;
  viewWidth: number;
}) {
  const [url, setUrl] = useState(tab.url);
  const [editing, setEditing] = useState(false);
  useEffect(() => { if (!editing) setUrl(isBlank(tab) ? "" : tab.url); }, [tab.url, editing]);
  // A new tab starts in the address bar, ready to search.
  useEffect(() => { if (isBlank(tab)) input.current?.focus(); }, [tab.id, tab.url, input]);
  const btn = "grid size-7 shrink-0 place-items-center text-slate-500 outline-none focus-visible:outline-none hover:text-slate-900 dark:text-muted dark:hover:text-white";
  return (
    <div className="flex shrink-0 items-center gap-1 border-b border-slate-200 px-2 py-1 dark:border-border">
      <button type="button" className={btn} onClick={() => send({ t: "nav", tab: tab.id, to: "back" })} aria-label="Atrás"><Icon icon={ArrowLeft} className="size-3.5" /></button>
      <button type="button" className={btn} onClick={() => send({ t: "nav", tab: tab.id, to: "forward" })} aria-label="Adelante"><Icon icon={ArrowRight} className="size-3.5" /></button>
      <button type="button" className={btn} onClick={() => send({ t: "nav", tab: tab.id, to: "reload" })} aria-label="Recargar"><Icon icon={ArrowClockwise} className="size-3.5" /></button>
      <form className="min-w-0 flex-1" onSubmit={(e) => { e.preventDefault(); setEditing(false); if (url.trim()) send({ t: "open", tab: tab.id, url: url.trim() }); }}>
        <input ref={input} value={url} onChange={(e) => setUrl(e.target.value)} onFocus={(e) => { setEditing(true); e.target.select(); }} onBlur={() => setEditing(false)}
          placeholder="Busca o escribe una dirección" spellCheck={false}
          className="h-7 w-full border-0 bg-transparent px-2 text-xs shadow-none outline-none focus-visible:outline-none ring-0 focus:outline-none focus-visible:outline-none focus:ring-0" />
      </form>
      <button type="button" className={btn} onClick={() => send({ t: "width", width: viewWidth > 0 ? 0 : 412 })}
        title={viewWidth > 0 ? "Ver a ancho completo" : "Ver en ancho de móvil"}
        aria-label={viewWidth > 0 ? "Ver a ancho completo" : "Ver en ancho de móvil"}>
        <Icon icon={viewWidth > 0 ? Desktop : DeviceMobile} className="size-3.5" />
      </button>
      <ZoneCommentButton active={zoneComment} disabled={!canZoneComment} onToggle={onToggleZoneComment} />
      <button type="button" onClick={() => send({ t: "control", on: !userControl })}
        title={userControl ? "Devolver el control al agente" : "Tomar el control: el agente podrá leer y capturar, pero no actuar"}
        className={`flex h-7 shrink-0 items-center gap-1 rounded-md px-2 text-xs ${userControl ? "bg-violet-100 text-violet-800 dark:bg-violet-900/40 dark:text-violet-200" : "text-slate-500 hover:bg-slate-100 dark:text-muted dark:hover:bg-raised"}`}>
        {userControl ? <><Icon icon={Robot} className="size-3.5" />Devolver</> : <><Icon icon={HandPointing} className="size-3.5" />Tomar el control</>}
      </button>
    </div>
  );
}

const buttons = ["left", "middle", "right"] as const;
const mods = (e: { altKey: boolean; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean }) => (e.altKey ? 1 : 0) | (e.ctrlKey ? 2 : 0) | (e.metaKey ? 4 : 0) | (e.shiftKey ? 8 : 0);

// Screencast draws the node's page and sends the user's input back.
function Screencast({ tab, frame, send, keyboard, disabled = false }: { keyboard: RefObject<HTMLTextAreaElement | null>; tab: string; frame: Frame | null; send: (m: Record<string, unknown>) => void; disabled?: boolean }) {
  const img = useRef<HTMLImageElement>(null);
  const lastMove = useRef(0);
  const point = (e: { clientX: number; clientY: number }) => {
    const el = img.current;
    if (!el || !frame) return null;
    const r = el.getBoundingClientRect();
    return { x: ((e.clientX - r.left) / r.width) * frame.w, y: ((e.clientY - r.top) / r.height) * frame.h };
  };
  const input = (method: string, params: Record<string, unknown>) => send({ t: "input", tab, method, params });
  const onMouse = (type: string) => (e: MouseEvent) => {
    if (disabled) return;
    const p = point(e);
    if (!p) return;
    if (type === "mouseMoved") { const n = Date.now(); if (n - lastMove.current < 40) return; lastMove.current = n; }
    if (type === "mousePressed") e.currentTarget.parentElement?.focus({ preventScroll: true });
    input("Input.dispatchMouseEvent", { type, ...p, button: type === "mouseMoved" ? "none" : buttons[e.button] ?? "left", clickCount: type === "mouseMoved" ? 0 : Math.max(1, e.detail), modifiers: mods(e) });
  };
  const onWheel = (e: WheelEvent) => { if (disabled) return; const p = point(e); if (p) input("Input.dispatchMouseEvent", { type: "mouseWheel", ...p, deltaX: e.deltaX, deltaY: e.deltaY, modifiers: mods(e) }); };
  const onKey = (type: "keyDown" | "keyUp") => (e: KeyboardEvent) => {
    if (disabled) return;
    e.preventDefault();
    const text = type === "keyDown" && e.key.length === 1 && !e.ctrlKey && !e.metaKey ? e.key : e.key === "Enter" && type === "keyDown" ? "\r" : undefined;
    input("Input.dispatchKeyEvent", { type: text ? "keyDown" : type === "keyDown" ? "rawKeyDown" : "keyUp", key: e.key, code: e.code, windowsVirtualKeyCode: e.keyCode, text, modifiers: mods(e) });
  };
  const touch = useRef<{ id: number; x: number; y: number; scrolling: boolean } | null>(null);
  const onTouch = (e: PointerEvent<HTMLImageElement>) => {
    if (disabled || e.pointerType === "mouse" || !e.isPrimary) return;
    const p = point(e);
    if (!p) return;
    if (e.type === "pointerdown") {
      // Suppress compatibility mouse events so a tap produces a single click.
      e.preventDefault();
      e.currentTarget.setPointerCapture(e.pointerId);
      touch.current = { id: e.pointerId, ...p, scrolling: false };
      return;
    }
    const start = touch.current;
    if (!start || start.id !== e.pointerId) return;
    const dx = start.x - p.x, dy = start.y - p.y;
    if (start.scrolling || Math.hypot(dx, dy) > 7) {
      input("Input.dispatchMouseEvent", { type: "mouseWheel", ...p, deltaX: dx, deltaY: dy });
      touch.current = { id: start.id, ...p, scrolling: true };
    } else if (e.type === "pointerup") {
      for (const type of ["mousePressed", "mouseReleased"]) {
        input("Input.dispatchMouseEvent", { type, ...p, button: "left", clickCount: 1 });
      }
    }
    if (e.type === "pointerup") touch.current = null;
  };

  // A real editable element is needed for mobile keyboards. Keep a sentinel so
  // Backspace produces an input event even after the last edit was forwarded.
  const keyPress = (key: "Backspace" | "Enter") => {
    const params = { key, code: key, windowsVirtualKeyCode: key === "Enter" ? 13 : 8 };
    input("Input.dispatchKeyEvent", key === "Enter" ? { ...params, type: "keyDown", text: "\r" } : { ...params, type: "rawKeyDown" });
    input("Input.dispatchKeyEvent", { ...params, type: "keyUp" });
  };
  const flush = (field: HTMLTextAreaElement) => {
    const value = field.value;
    field.value = "\u200b";
    if (disabled || !frame) return;
    const text = value.replace(/^\u200b/, "");
    if (!value) keyPress("Backspace");
    else if (text === "\n") keyPress("Enter");
    else if (text) input("Input.insertText", { text });
  };
  if (!frame) return <div className="grid h-full place-items-center text-sm text-slate-500 dark:text-muted">Cargando la página…</div>;
  return (
    <div data-no-swipe data-panel-focus tabIndex={0} className="relative flex h-full items-center justify-center overflow-hidden outline-none"
      onKeyDown={onKey("keyDown")} onKeyUp={onKey("keyUp")} onContextMenu={(e) => e.preventDefault()}>
      <textarea ref={keyboard} tabIndex={-1} aria-label="Escribir en el navegador remoto" defaultValue={"\u200b"}
        className="pointer-events-none absolute left-0 top-0 size-px resize-none opacity-0" disabled={disabled}
        autoComplete="off" autoCorrect="off" autoCapitalize="off" spellCheck={false}
        onFocus={(e) => e.currentTarget.setSelectionRange(1, 1)}
        onKeyDown={(e) => e.stopPropagation()} onKeyUp={(e) => e.stopPropagation()}
        onInput={(e) => { if (!(e.nativeEvent as InputEvent).isComposing) flush(e.currentTarget); }}
        onCompositionEnd={(e) => flush(e.currentTarget)} />
      <img ref={img} src={frame.src} alt="" draggable={false} className="max-h-full max-w-full shrink-0 touch-none select-none"
        onPointerDown={onTouch} onPointerMove={onTouch} onPointerUp={onTouch} onPointerCancel={() => { touch.current = null; }}
        onMouseDown={onMouse("mousePressed")} onMouseUp={onMouse("mouseReleased")} onMouseMove={onMouse("mouseMoved")} onWheel={onWheel} />
    </div>
  );
}
