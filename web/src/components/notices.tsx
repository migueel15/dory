import { Ticket,Bell,BellRinging,Check,CheckCircle,ClipboardText,GitBranch,GitMerge,Question,WarningCircle,X } from "@phosphor-icons/react";
import { exposed,visibleNotices } from "./notice-visibility";
import { Icon,type IconComponent } from "./icon";
import { MenuRow,MenuRowContent,menuRow } from "./menu-row";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useEffect,useId,useRef,useState } from "react";
import { req } from "../api/client";
import { qk } from "../api/queries/keys";
import { useNotices as useNoticeInbox,useReadNotices } from "../api/queries/settings";
import type { Notice } from "../api/types.gen";
import { ago } from "../features/board/card-layout";
import { Button,ErrorText,iconButton,Notice as Empty,Segmented,uuid } from "./ui";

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

const GOOD = "text-emerald-600 dark:text-emerald-400";
const WARN = "text-amber-600 dark:text-amber-400";
const BAD = "text-red-600 dark:text-red-400";
const NEUTRAL = "text-slate-500 dark:text-muted";

// KINDS gives each event its icon, its state color and the name of what it is about.
const KINDS: Record<string, { icon: IconComponent; tone: string; label: string }> = {
  "thread.idle": { icon: CheckCircle, tone: GOOD, label: "Hilo" },
  "thread.error": { icon: WarningCircle, tone: BAD, label: "Hilo" },
  "thread.waiting": { icon: Question, tone: WARN, label: "Hilo" },
  "plan.ready": { icon: ClipboardText, tone: WARN, label: "Plan" },
  "plan.accepted": { icon: ClipboardText, tone: GOOD, label: "Plan" },
  "task.ready_to_merge": { icon: GitMerge, tone: GOOD, label: "Tarea" },
  "usage.expiring": { icon: Ticket, tone: WARN, label: "Recarga" },
  "branch.not_synced": { icon: GitBranch, tone: WARN, label: "Rama" },
};
const kindOf = (kind: string) => KINDS[kind] ?? { icon: Bell, tone: NEUTRAL, label: "Aviso" };

// NoticeContent is what a notice shows, the same in the inbox and in a toast.
// Its icon size is forced: the sidebar enlarges every svg inside it, and the
// inbox panel is one of its descendants.
function NoticeContent({ notice: n, strong, time, date }: { notice: Notice; strong: boolean; time: string; date?: string }) {
  const kind = kindOf(n.kind);
  return (
    <span className="flex items-start gap-2.5">
      <Icon icon={kind.icon} className={`mt-0.5 !size-4 shrink-0 ${kind.tone}`} />
      <span className="min-w-0 flex-1">
        <span className={`block break-words text-sm ${strong ? "font-semibold" : ""}`}>{n.title}</span>
        {n.body && <span className="line-clamp-2 break-words text-sm text-slate-600 dark:text-text-secondary">{n.body}</span>}
        <span className="mt-0.5 block text-xs text-slate-500 dark:text-muted">{kind.label} · <span title={date}>{time}</span></span>
      </span>
    </span>
  );
}

// useNotices lists the inbox, newest first; it is shared by every device of the mesh.
function useNotices() {
  return useNoticeInbox({ refetchInterval: 60_000 });
}

const PAGE_SIZE = 50;
const dateFmt = new Intl.DateTimeFormat("es", { dateStyle: "short", timeStyle: "medium" });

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
  const [filter, setFilter] = useState<"all" | "unread">("all");
  // Only render the list while the popover is open; rendering again on open
  // also brings the relative times up to date.
  const [open, setOpen] = useState(false);
  const [visible, setVisible] = useState(PAGE_SIZE);
  const shown = filter === "unread" ? unread : list;
  const displayed = open ? shown.slice(0, visible) : [];
  // hold keeps the panel's height while its list gets shorter, so the controls
  // stay under the pointer. place releases it the next time the panel opens.
  const hold = () => { if (panel.current) panel.current.style.minHeight = `${panel.current.offsetHeight}px`; };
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
    p.style.minHeight = "";
    const r = t.getBoundingClientRect();
    if (row) {
      // The row sits low on the screen, so the panel opens above it.
      Object.assign(p.style, { width: `${window.innerWidth - 24}px`, left: "12px", top: "auto", bottom: `${window.innerHeight - r.top + 8}px`, maxHeight: `${Math.round(r.top - 60)}px` });
      return;
    }
    const width = Math.min(400, window.innerWidth - 24);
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
        <button ref={trigger} type="button" popoverTarget={popoverId} onClick={() => requestAnimationFrame(place)} className={`relative ${menuRow}`}>
          <MenuRowContent icon={Bell} label="Avisos" value={unread.length > 0 ? `${unread.length > 99 ? "99+" : unread.length} sin leer` : undefined} arrow />
          {unread.length > 0 && <span className="absolute left-7 top-[calc(50%-0.625rem)] size-2 rounded-full bg-blue-600" aria-hidden="true" />}
        </button>
      ) : (
        <button ref={trigger} type="button" popoverTarget={popoverId} title={unread.length ? `Avisos, ${unread.length} sin leer` : "Avisos"} aria-label={unread.length ? `Avisos, ${unread.length} sin leer` : "Avisos"} onClick={() => requestAnimationFrame(place)}
          className="grid size-full min-h-11 min-w-11 place-items-center rounded-md hover:bg-slate-200 sm:min-h-0 sm:min-w-0 dark:hover:bg-raised">
          <span className="relative">
            <Icon icon={Bell} className="size-5" />
            {unread.length > 0 && <span className="absolute right-0 top-0 size-2 rounded-full bg-blue-600" aria-hidden="true" />}
          </span>
        </button>
      )}
      <div ref={panel} id={popoverId} popover="auto" role="dialog" aria-label="Avisos"
        onToggle={(e) => { const next = e.newState === "open"; setOpen(next); if (next) place(); else { setFilter("all"); setVisible(PAGE_SIZE); } }}
        className="fixed m-0 flex-col overflow-hidden rounded-xl border border-slate-200 bg-white p-0 text-slate-900 shadow-xl open:flex dark:border-border dark:bg-surface dark:text-text">
        <div className="shrink-0 space-y-2 border-b border-slate-200 px-3 py-2 dark:border-border">
          <div className="flex min-h-11 items-center gap-2 sm:min-h-8">
            <h2 className="text-base font-semibold">Avisos</h2>
            {unread.length > 0 && <span className="text-xs text-slate-500 dark:text-muted">{unread.length} sin leer</span>}
            {unread.length > 0 && <Button variant="bare" className="-mr-2 ml-auto" onClick={() => { hold(); read.mutate([]); }}>Marcar leídos</Button>}
          </div>
          {list.length > 0 && <Segmented label="Filtrar avisos" size="sm" value={filter} onChange={(v) => { hold(); setFilter(v); setVisible(PAGE_SIZE); }} options={[["all", "Todos"], ["unread", "Sin leer"]]} />}
        </div>
        <div
          onScroll={(e) => {
            if (visible >= shown.length) return;
            const el = e.currentTarget;
            if (el.scrollHeight - el.scrollTop - el.clientHeight < 200) setVisible((v) => Math.min(shown.length, v + PAGE_SIZE));
          }}
          className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-1.5 [scrollbar-gutter:stable]">
          {open && shown.length === 0 && (notices.isError && !notices.data ? <ErrorText error={notices.error} /> : <Empty loading={notices.isPending}>{filter === "unread" ? "No hay avisos sin leer." : "No hay avisos."}</Empty>)}
          {displayed.length > 0 && (
            <ul className="space-y-0.5">
              {displayed.map((n) => (
                <li key={n.id} className="group relative flex items-start rounded-md hover:bg-slate-100 dark:hover:bg-raised">
                  {!n.read_at && <span className="pointer-events-none absolute left-1.5 top-3.5 size-2 rounded-full bg-blue-600" role="img" aria-label="Sin leer" />}
                  <button type="button" onClick={() => go(n)} className="min-h-11 min-w-0 flex-1 rounded-md py-2 pl-5 pr-1 text-left">
                    <NoticeContent notice={n} strong={!n.read_at} time={ago(n.created_at)} date={dateFmt.format(new Date(n.created_at))} />
                  </button>
                  {/* The slot stays when the notice is read, so its text never reflows. */}
                  <span className="size-11 shrink-0 sm:m-1.5 sm:size-6">
                    {!n.read_at && (
                      <button type="button" title="Marcar como leído" aria-label={`Marcar como leído: ${n.title}`} onClick={() => { hold(); read.mutate([n.id]); }}
                        className={`${iconButton} !size-full !min-w-0 focus-visible:opacity-100 group-hover:opacity-100 pointer-fine:opacity-0`}>
                        <Icon icon={Check} className="!size-4" />
                      </button>
                    )}
                  </span>
                </li>
              ))}
            </ul>
          )}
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
      className="toast-in pointer-events-auto flex touch-pan-y items-start rounded-xl border border-slate-200 bg-white shadow-lg dark:border-border dark:bg-surface"
      onPointerDown={(e) => { start.current = e.clientX; moved.current = false; }}
      onPointerMove={(e) => { if (start.current === undefined) return; const d = e.clientX - start.current; if (!moved.current && Math.abs(d) > 6) { moved.current = true; e.currentTarget.setPointerCapture(e.pointerId); } if (moved.current) setDx(d); }}
      onPointerUp={() => { start.current = undefined; if (Math.abs(dx) > 80) close(); else setDx(0); }}
      onPointerCancel={() => { start.current = undefined; setDx(0); }}>
      <button type="button" onClick={() => { if (!moved.current) onOpen(); }} className="min-w-0 flex-1 rounded-xl py-3 pl-3 pr-1 text-left">
        <NoticeContent notice={n} strong time="Ahora" />
      </button>
      <button type="button" title="Cerrar" aria-label="Cerrar aviso" onClick={close}
        className={`${iconButton} max-sm:!size-11 sm:m-1.5`}>
        <Icon icon={X} className="size-4" />
      </button>
    </div>
  );
}
