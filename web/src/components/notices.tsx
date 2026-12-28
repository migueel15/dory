import { Bell,BellRinging,Tray,X } from "@phosphor-icons/react";
import { exposed,visibleNotices } from "./notice-visibility";
import { Icon } from "./icon";
import { MenuRow,MenuRowContent,menuRow } from "./menu-row";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useEffect,useId,useRef,useState } from "react";
import { req } from "../api/client";
import { qk } from "../api/queries/keys";
import { useNotices as useNoticeInbox,useReadNotices } from "../api/queries/settings";
import type { Notice } from "../api/types.gen";
import { Button,uuid } from "./ui";

const b64 = (s: string) => {
  const raw = atob((s + "=".repeat((4 - (s.length % 4)) % 4)).replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
};

// subscribeNotices asks for permission and registers this browser for push
// notices from this node (the phone app subscribes to the server node).
export async function subscribeNotices() {
  if (!("Notification" in window)) throw new Error("Este navegador no admite avisos");
  if ((await Notification.requestPermission()) !== "granted") throw new Error("Permiso denegado");
  const reg = await navigator.serviceWorker?.ready;
  if (reg?.pushManager) {
    const { key } = await req<{ key: string }>("GET", "/push/key");
    const sub = (await reg.pushManager.getSubscription()) ?? (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64(key) }));
    await req("POST", "/push/subscriptions", sub.toJSON());
  }
}

// NoticesRow enables push and system notices on this device, from the phone's
// "Más" panel. Once allowed, only the system can turn them off.
export function NoticesRow() {
  const [perm, setPerm] = useState(() => ("Notification" in window ? Notification.permission : "denied"));
  const [error, setError] = useState("");
  const on = perm === "granted";
  return (
    <>
      <MenuRow icon={on ? BellRinging : Bell} label="Avisos en este móvil" value={on ? "Activados" : "Activar"} disabled={on}
        onClick={() => { setError(""); subscribeNotices().then(() => setPerm("granted"), (e: Error) => { setError(e.message); if ("Notification" in window) setPerm(Notification.permission); }); }} />
      {error && <p role="alert" className="px-4 pb-3 pl-12 text-sm text-red-600 dark:text-red-400">{error}</p>}
    </>
  );
}

type NoticeSetting = { kind: string; title: string; mode: "auto" | "push" | "app" | "off" };

// useNotices lists the inbox, newest first; it is shared by every device of the mesh.
function useNotices() {
  return useNoticeInbox({ refetchInterval: 60_000 });
}

// NoticeInbox shows the inbox with its unread counter. Reading a notice marks
// it read on every device. With row it is a line of the phone's "Más" panel,
// and onNavigate runs when a notice opens its page.
export function NoticeInbox({ row, onNavigate }: { row?: boolean; onNavigate?: () => void } = {}) {
  const popoverId = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const notices = useNotices();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const read = useReadNotices({
    onSettled: () => qc.invalidateQueries({ queryKey: qk.notices() })
  });
  const list = notices.data ?? [];
  const unread = list.filter((n) => !n.read_at);
  const go = (n: Notice) => {
    if (!n.read_at) read.mutate([n.id]);
    panel.current?.hidePopover();
    if (n.url) {
      onNavigate?.();
      navigate({ to: n.url as never });
    }
  };
  // place opens the panel to the right of the icon, clamped to the viewport.
  const place = () => {
    const t = trigger.current, p = panel.current;
    if (!t || !p) return;
    const r = t.getBoundingClientRect();
    if (row) {
      // The row sits low on the screen, so the panel opens above it.
      Object.assign(p.style, { width: `${window.innerWidth - 24}px`, left: "12px", top: "auto", bottom: `${window.innerHeight - r.top + 8}px`, maxHeight: `${Math.round(r.top - 60)}px` });
      return;
    }
    const width = Math.min(360, window.innerWidth - 24);
    const left = r.right + 8 + width <= window.innerWidth - 12 ? r.right + 8 : Math.max(12, window.innerWidth - width - 12);
    // Beside the icon it grows upwards from the icon's bottom edge; below it, downwards.
    const beside = left === r.right + 8;
    p.style.width = `${width}px`;
    p.style.left = `${left}px`;
    p.style.top = beside ? "auto" : `${r.bottom + 8}px`;
    p.style.bottom = beside ? `${window.innerHeight - r.bottom}px` : "auto";
    // Under half the room it has, so it reads as a pop-up and not a full column.
    p.style.maxHeight = `${Math.round(0.45 * (beside ? r.bottom - 12 : window.innerHeight - r.bottom - 20))}px`;
  };
  useEffect(() => {
    const again = (e?: Event) => {
      // Scrolling the list itself must not move or resize the panel.
      if (e?.type === "scroll" && panel.current?.contains(e.target as Node)) return;
      if (panel.current?.matches(":popover-open")) place();
    };
    window.addEventListener("resize", again);
    return () => { window.removeEventListener("resize", again); };
  }, []);
  // One wrapper: the sidebar sizes its direct children, and the panel must not be one.
  return (
    <div>
      {row ? (
        <button ref={trigger} type="button" popoverTarget={popoverId} onClick={() => requestAnimationFrame(place)} className={menuRow}>
          <MenuRowContent icon={Tray} label="Avisos" value={unread.length > 0 ? `${unread.length > 99 ? "99+" : unread.length} sin leer` : undefined} arrow />
        </button>
      ) : (
        <button ref={trigger} type="button" popoverTarget={popoverId} title="Avisos" aria-label={unread.length ? `Avisos, ${unread.length} sin leer` : "Avisos"} onClick={() => requestAnimationFrame(place)}
          className="relative grid size-full min-h-11 min-w-11 place-items-center rounded-md hover:bg-slate-200 sm:min-h-0 sm:min-w-0 dark:hover:bg-raised">
          <Icon icon={Tray} className="size-5" />
          {unread.length > 0 && <span className="absolute right-0.5 top-0.5 grid min-w-4 place-items-center rounded-full bg-blue-600 px-1 text-[10px] font-bold leading-4 text-white">{unread.length > 99 ? "99+" : unread.length}</span>}
        </button>
      )}
      <div ref={panel} id={popoverId} popover="auto" role="dialog" aria-label="Avisos" onToggle={(e) => { if (e.newState === "open") place(); }}
        className="fixed m-0 overflow-auto overscroll-contain [scrollbar-gutter:stable] rounded-xl border border-slate-200 bg-white p-3 text-slate-900 shadow-xl dark:border-border dark:bg-surface dark:text-white">
          <h2 className="sticky -top-3 z-10 -mx-3 -mt-3 mb-2 bg-white px-3 pb-2 pt-3 text-base font-semibold dark:bg-surface">Avisos</h2>
          <div className="space-y-2">
            {unread.length > 0 && <Button variant="ghost" onClick={() => read.mutate([])}>Marcar todos como leídos</Button>}
            {list.length === 0 && <p className="text-sm text-slate-500 dark:text-muted">No hay avisos.</p>}
            <ul className="space-y-1">
              {list.map((n) => (
                <li key={n.id}>
                  <button type="button" onClick={() => go(n)} className="flex w-full items-start gap-2 rounded-md px-2 py-2 text-left hover:bg-slate-100 dark:hover:bg-raised">
                    <span className={`mt-1.5 size-2 shrink-0 rounded-full ${n.read_at ? "bg-transparent" : "bg-blue-600"}`} aria-hidden="true" />
                    <span className="min-w-0 flex-1">
                      <span className={`block text-sm ${n.read_at ? "" : "font-semibold"}`}>{n.title}</span>
                      {n.body && <span className="block truncate text-sm text-slate-500 dark:text-muted">{n.body}</span>}
                      <span className="block text-xs text-slate-400 dark:text-muted">{new Date(n.created_at).toLocaleString()}</span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </div>
      </div>
    </div>
  );
}

// One id per loaded interface, so the mesh can tell open interfaces apart.
const interfaceId = uuid();

// idleAfter is how long without input before a focused interface counts as
// unattended.
const idleAfter = 5 * 60_000;
const focused = () => document.visibilityState === "visible" && document.hasFocus();
let lastInput = 0;

// usePresence tells the node whether this interface is open and has the
// focus. The node expires it if the heartbeat stops (a closed tab, a killed app).
function usePresence() {
  useEffect(() => {
    const send = (state: string) => fetch("/api/presence", { method: "POST", credentials: "include", keepalive: true, headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: interfaceId, state }) }).catch(() => {});
    // Focus means the user is at this interface now: visible, focused and
    // touched recently. A window left focused (the user walked away, the
    // screen locked) stops counting, so the phone gets the notices again.
    lastInput = 0;
    let sent = "";
    const state = () => (focused() && Date.now() - lastInput < idleAfter ? "focus" : "open");
    const beat = () => {
      sent = state();
      send(sent);
    };
    const active = (event: Event) => {
      if (!event.isTrusted) return;
      lastInput = Date.now();
      if (sent !== state()) beat();
    };
    beat();
    const id = setInterval(beat, 15_000);
    const inputs = ["keydown", "pointerdown", "wheel", "touchstart"];
    inputs.forEach((e) => window.addEventListener(e, active, { passive: true }));
    window.addEventListener("focus", beat);
    window.addEventListener("blur", beat);
    document.addEventListener("visibilitychange", beat);
    const leave = () => send("closed");
    window.addEventListener("pagehide", leave);
    return () => {
      clearInterval(id);
      inputs.forEach((e) => window.removeEventListener(e, active));
      window.removeEventListener("focus", beat);
      window.removeEventListener("blur", beat);
      document.removeEventListener("visibilitychange", beat);
      window.removeEventListener("pagehide", leave);
      leave();
    };
  }, []);
}

// A transient failure must not permanently consume a newly seen notice.
// Only retry requests, never the act of displaying an alert.
async function retry<T>(request: () => Promise<T>): Promise<T> {
  try { return await request(); } catch {
    await new Promise(resolve => setTimeout(resolve, 500));
    return request();
  }
}

async function candidate() {
  const idle = await window.doryDesktop?.idle?.();
  if (idle === -1) return;
  const age = Math.max(0, Date.now() - lastInput);
  const age_ms = idle == null ? age : Math.min(age, idle);
  if (age_ms >= idleAfter) return;
  if (focused()) return { channel: "focus", age_ms };
  if (idle != null && window.doryDesktop?.notice) return { channel: "desktop", age_ms };
}

const system = new Map<string, Notification>();
const desktopAlerts = new Set<string>();
const presented = (id: string) => retry(() => req("POST", "/notices/" + id + "/presented"));
const markRead = (ids: string[]) => req("POST", "/notices/read", { ids });

export function NoticeAlerts() {
  usePresence();
  const notices = useNotices();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const seen = useRef<Set<string> | undefined>(undefined);
  const [toasts, setToasts] = useState<(Notice & { automatic: boolean })[]>([]);
  const open = (n: Notice) => {
    setToasts(t => t.filter(x => x.id !== n.id));
    if (!n.read_at) void markRead([n.id]).catch(() => {});
    if (n.url) navigate({ to: n.url as never });
  };
  useEffect(() => window.doryDesktop?.onNotice?.(id => {
    const n = qc.getQueryData<Notice[]>(qk.notices())?.find(x => x.id === id);
    if (n) open(n);
  }), [qc, navigate]);

  // A later deliberate visit also clears a notification on another device.
  // Never infer that visit from a replicated update in an unattended window.
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const visit = () => {
      clearTimeout(timer);
      timer = setTimeout(async () => {
        if (!focused() || Date.now() - lastInput >= idleAfter) return;
        const visible = await visibleNotices();
        const ids = (qc.getQueryData<Notice[]>(qk.notices()) ?? [])
          .filter(n => !n.read_at && visible.has(n.id)).map(n => n.id);
        if (focused() && ids.length) void markRead(ids).catch(() => {});
      }, 350);
    };
    const inputs = ["pointerup", "keyup", "wheel", "touchend"];
    inputs.forEach(e => window.addEventListener(e, visit, { passive: true }));
    return () => { clearTimeout(timer); inputs.forEach(e => window.removeEventListener(e, visit)); };
  }, [qc]);

  useEffect(() => {
    if (!notices.data) return;
    const known = seen.current;
    seen.current = new Set(notices.data.map(n => n.id));
    if (!known) return;
    const read = new Set(notices.data.filter(n => n.read_at).map(n => n.id));
    setToasts(t => t.filter(n => !read.has(n.id)));
    for (const id of read) {
      system.get(id)?.close();
      system.delete(id);
      if (desktopAlerts.delete(id)) void window.doryDesktop?.notice?.(id);
    }
    if (read.size && navigator.serviceWorker?.controller) {
      void navigator.serviceWorker.getRegistration().then(async reg => {
        if (reg?.getNotifications) for (const alert of await reg.getNotifications()) if (read.has(alert.tag)) alert.close();
      }).catch(() => {});
    }
    const fresh = notices.data.filter(n => !n.read_at && !n.presented_at && !known.has(n.id) && Date.now() - Date.parse(n.created_at) < 120_000);
    if (!fresh.length) return;
    const release = (n: Notice) => seen.current?.delete(n.id);
    const show = async (n: Notice, mode: NoticeSetting["mode"]) => {
      if (mode === "off") return;
      if (mode === "auto") {
        const won = await retry(async () => {
          const entry = await candidate();
          return entry && req<boolean>("POST", "/notices/claim", { id: n.id, ...entry });
        }).catch(() => { release(n); return false; });
        if (!won || !await candidate()) return;
        const visible = focused() && (await visibleNotices()).has(n.id);
        const current = qc.getQueryData<Notice[]>(qk.notices())?.find(x => x.id === n.id);
        if (!current || current.read_at || current.presented_at) return;
        if (visible && focused()) { await retry(() => markRead([n.id])); return; }
      }
      if (focused() && mode !== "push") {
        setToasts(t => [{ ...n, automatic: mode === "auto" }, ...t].slice(0, 3));
        setTimeout(() => setToasts(t => t.filter(x => x.id !== n.id)), 8000);
        return;
      }
      if (mode === "app" || "DoryAndroid" in window) return;
      if (window.doryDesktop?.notice) {
        if (!await window.doryDesktop.notice(n.id, n.title, n.body)) return;
        desktopAlerts.add(n.id);
      } else {
        if (!("Notification" in window) || Notification.permission !== "granted") return;
        const alert = new Notification(n.title, { body: n.body, tag: n.id, icon: "/icon-192.png" });
        system.set(n.id, alert);
        alert.onclose = () => system.delete(n.id);
        alert.onclick = () => { window.focus(); open(n); };
      }
      if (mode === "auto") await presented(n.id);
    };
    retry(() => req<NoticeSetting[]>("GET", "/notice-settings")).then(settings => {
      for (const n of fresh) void show(n, settings.find(s => s.kind === n.kind)?.mode ?? "auto").catch(() => {});
    }).catch(() => fresh.forEach(release));
  }, [notices.data]);
  if (toasts.length === 0) return null;
  return (
    <div className="pointer-events-none fixed inset-x-4 top-[calc(env(safe-area-inset-top)+0.5rem)] z-[60] flex flex-col gap-2 sm:inset-x-auto sm:bottom-4 sm:right-4 sm:top-auto sm:w-80" role="status">
      {toasts.map((n) => (
        <Toast key={n.id} notice={n} onDismiss={() => setToasts((t) => t.filter((x) => x.id !== n.id))}
          onOpen={() => open(n)} />
      ))}
    </div>
  );
}

// Toast is one in-app notice. A sideways swipe or the close button dismisses
// it, so it never blocks the composer underneath for long.
function Toast({ notice: n, onOpen, onDismiss }: { notice: Notice & { automatic: boolean }; onOpen: () => void; onDismiss: () => void }) {
  const card = useRef<HTMLDivElement>(null);
  const confirmed = useRef(false);
  const close = () => {
    if (n.automatic && !confirmed.current) void presented(n.id).catch(() => {});
    onDismiss();
  };
  const dismiss = useRef(onDismiss);
  useEffect(() => { dismiss.current = onDismiss; }, [onDismiss]);
  useEffect(() => {
    if (!n.automatic) return;
    // Wait for the entrance animation. An obscured card must not silence
    // Android or reappear later when the covering dialog is dismissed.
    const timer = setTimeout(() => {
      if (!focused() || !card.current || !exposed(card.current)) { dismiss.current(); return; }
      confirmed.current = true;
      void presented(n.id).catch(() => { confirmed.current = false; });
    }, 350);
    return () => clearTimeout(timer);
  }, [n]);
  const [dx, setDx] = useState(0);
  const start = useRef<number | undefined>(undefined);
  const moved = useRef(false);
  return (
    <div ref={card} style={{ transform: `translateX(${dx}px)`, opacity: 1 - Math.min(Math.abs(dx) / 160, 0.8), transition: start.current === undefined ? "transform 150ms, opacity 150ms" : "none" }}
      className="toast-in pointer-events-auto flex touch-pan-y items-start rounded-lg border border-slate-200 bg-white shadow-lg dark:border-border dark:bg-surface"
      onPointerDown={(e) => { start.current = e.clientX; moved.current = false; }}
      onPointerMove={(e) => { if (start.current === undefined) return; const d = e.clientX - start.current; if (!moved.current && Math.abs(d) > 6) { moved.current = true; e.currentTarget.setPointerCapture(e.pointerId); } if (moved.current) setDx(d); }}
      onPointerUp={() => { start.current = undefined; if (Math.abs(dx) > 80) close(); else setDx(0); }}
      onPointerCancel={() => { start.current = undefined; setDx(0); }}>
      <button type="button" onClick={() => { if (!moved.current) onOpen(); }} className="min-w-0 flex-1 p-3 text-left">
        <span className="block text-sm font-semibold">{n.title}</span>
        {n.body && <span className="block truncate text-sm text-slate-500 dark:text-muted">{n.body}</span>}
      </button>
      <button type="button" aria-label="Cerrar aviso" onClick={close}
        className="grid min-h-11 min-w-11 shrink-0 place-items-center rounded-md text-slate-400 hover:text-slate-700 dark:hover:text-white">
        <Icon icon={X} aria-hidden="true" className="size-4" />
      </button>
    </div>
  );
}
