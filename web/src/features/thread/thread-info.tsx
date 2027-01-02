import { CaretDown,ClockClockwise,Copy,Database,GitBranch,GitDiff,Globe,Info,X } from "@phosphor-icons/react";
import { useAnchor } from "../../lib/anchor";
import { Icon } from "../../components/icon";
import { useQueryClient } from "@tanstack/react-query";
import { DetailExpansion, DetailList, DetailSection } from "./detail-section";
import { ThreadPull } from "./thread-pull";
import { useAutomations } from "../../api/queries/automations";
import { ThreadAutomations } from "../automations/thread-automations";
import { useEffect,useRef,useState,type ReactNode } from "react";
import { ApiError,type ThreadService,type ThreadView,type UsageWindow } from "../../api/client";
import { useBoard,useCard,useMesh,useNode } from "../../api/queries/hooks";
import { qk } from "../../api/queries/keys";
import { useMigrateThread,useStopThreadService,useThreadDiff,useThreadServices } from "../../api/queries/threads";
import { EnvIcon } from "../../components/env-icon";
import { PaceMark } from "../../components/pace-mark";
import { HoverCard } from "../../components/tooltip";
import { copyText } from "../../components/ui";
import { useDiffBase } from "../../lib/diff-base";
import { storage,storageKeys } from "../../lib/storage";
import { useMobile } from "../../lib/use-mobile";
import { expectedRemaining,windowLabel,windowMinutes,windowReset } from "../../lib/usage-pace";
import { modeFeatures,threadMode } from "../../thread-mode";
import { RelatedConversations,Subagents } from "../chat/subagents";

// diffStat counts added and removed lines of a unified diff.
function diffStat(diff: string) {
  let add = 0, del = 0;
  for (const line of diff.split("\n")) {
    if (line.startsWith("+++") || line.startsWith("---")) continue;
    if (line.startsWith("+")) add++;
    else if (line.startsWith("-")) del++;
  }
  return { add, del };
}

const readOpen = (key: string) => {
  try {
    const v = storage.get(key);
    if (v === "0") return false;
    if (v === "1") return true;
  } catch { /* per-viewer only */ }
  return typeof window === "undefined" || window.matchMedia("(min-width: 640px)").matches;
};

const interactiveRow = "flex min-h-9 items-center gap-2.5 rounded-lg px-1.5 py-1.5 text-left text-sm transition-colors enabled:hover:bg-slate-100 dark:enabled:hover:bg-raised";
const actionRow = `mx-2.5 ${interactiveRow}`;
const row = "flex items-center gap-2.5 px-4 py-2 text-sm";

// headerCardHeight keeps a header card above the phone tab bar and the system areas.
export const headerCardHeight = "max-h-[calc(100dvh-7rem)] max-sm:max-h-[calc(100dvh_-_var(--safe-top)_-_var(--tabbar)_-_4.5rem)]";

// headerButton is the look of the thread header buttons that open a card: details and task.
// On phones they are as tall as the floating menu button and share one box in the header.
export const headerButton = (active: boolean) => `relative grid size-8 place-items-center rounded-md text-slate-600 hover:bg-slate-100 max-sm:size-[2.875rem] max-sm:rounded-full dark:text-text-secondary dark:hover:bg-raised ${active ? "bg-slate-100 dark:bg-raised" : ""}`;

// ThreadInfo is a button that opens a card with where the thread runs, its
// branch, its changes and the remaining usage of its provider.
// It stays open while the chat is used; only its button closes it. On phones,
// and while the side panel is open (beside), it hides and works as a pop-up that
// closes on any click or key outside it, without touching the remembered state,
// which comes back when the side panel closes.
// Only one card shows at a time: hidden is true while the task card is open,
// and onOpen tells the header that this card is opening instead.
// heading goes first in the card: on phones, the title that the header leaves out.
export function ThreadInfo({ t, diff: showingDiff, toggleDiff, popup: beside = false, hidden = false, onOpen, heading }: { t: ThreadView; heading?: ReactNode; diff: boolean; toggleDiff: () => void; popup?: boolean; hidden?: boolean; onOpen?: () => void }) {
  // Each thread remembers whether its panel was left open, in this browser.
  const key = storageKeys.threadInfo(t.id);
  const [open, setOpenState] = useState(() => readOpen(key));
  useEffect(() => setOpenState(readOpen(key)), [key]);
  const mobile = useMobile();
  const popup = beside || mobile;
  const [pop, setPop] = useState(false);
  useEffect(() => setPop(false), [beside, mobile, key]);
  const wrap = useRef<HTMLDivElement>(null);
  // Leaving the field first saves a title being renamed in the card.
  const closePop = () => { if (document.activeElement instanceof HTMLElement && wrap.current?.contains(document.activeElement)) document.activeElement.blur(); setPop(false); };
  useEffect(() => {
    if (!popup || !pop) return;
    // The menu opened from the title is drawn outside the card but belongs to it.
    const close = (e: Event) => { if (!wrap.current?.contains(e.target as Node) && !(e.target instanceof Element && e.target.closest("[role=menu]"))) closePop(); };
    document.addEventListener("pointerdown", close, true);
    document.addEventListener("keydown", close, true);
    // A tap inside an embedded page only reaches this window as a loss of focus.
    const blur = () => { if (document.activeElement instanceof HTMLIFrameElement) setPop(false); };
    window.addEventListener("blur", blur);
    return () => { document.removeEventListener("pointerdown", close, true); document.removeEventListener("keydown", close, true); window.removeEventListener("blur", blur); };
  }, [popup, pop]);
  // The task card replaces this one: opening it closes this card for good.
  useEffect(() => { if (hidden) { setPop(false); setOpen(false); } }, [hidden]); // eslint-disable-line react-hooks/exhaustive-deps
  const shown = !hidden && (popup ? pop : open);
  const features = modeFeatures(threadMode(t));
  const subscriptions = useAutomations(t.id).data ?? [];
  const activeSubscriptions = subscriptions.filter((a) => a.status === "active").length;
  const [managing, setManaging] = useState<string>();
  const qc = useQueryClient();
  const services = useThreadServices(t.id, { enabled: shown, refetchInterval: 3000 });
  const [serviceRows, setServiceRows] = useState<{ service: ThreadService; leaving: boolean }[]>([]);
  useEffect(() => {
    const next = services.data ?? [];
    const key = (s: ThreadService) => `${s.pid}:${s.address}:${s.port}`;
    const present = new Set(next.map(key));
    setServiceRows((rows) => [...next.map((service) => ({ service, leaving: false })), ...rows.filter((row) => !present.has(key(row.service))).map((row) => ({ ...row, leaving: true }))]);
    const timer = setTimeout(() => setServiceRows((rows) => rows.filter((row) => !row.leaving)), 180);
    return () => clearTimeout(timer);
  }, [services.data]);
  const stopService = useStopThreadService(t.id, {
    onSettled: () => qc.invalidateQueries({ queryKey: qk.threadServices(t.id) })
  });
  const toggle = () => {
    if (hidden) { onOpen?.(); return popup ? setPop(true) : setOpen(true); }
    return popup ? (pop ? closePop() : setPop(true)) : setOpen(!open);
  };
  const setOpen = (v: boolean) => { setOpenState(v); try { storage.set(key, v ? "1" : "0"); } catch { /* per-viewer only */ } };
  const panel = useRef<HTMLDivElement>(null);
  useAnchor({ open: shown, trigger: wrap, panel, at: "thread top-right" });
  const [hover, setHoverNow] = useState<{ el: HTMLElement; w: UsageWindow } | null>(null);
  // The card waits for the pointer to rest on a row, so passing over does not flash it.
  const wait = useRef<ReturnType<typeof setTimeout>>(undefined);
  const setHover = (h: { el: HTMLElement; w: UsageWindow } | null) => { clearTimeout(wait.current); if (h) wait.current = setTimeout(() => setHoverNow(h), 500); else setHoverNow(null); };
  useEffect(() => () => clearTimeout(wait.current), []);
  const node = useNode({ staleTime: 60_000 });
  const card = useCard(t.task_id, { enabled: shown && !!t.task_id, staleTime: 30_000 });
  // The thread projection keeps link order even for PRs shared with other threads.
  const board = useBoard("", { enabled: shown && features.git, staleTime: 30_000, refetchInterval: 30_000 }, true);
  const own = board.data?.cards.find(c => c.id === t.id);
  const current = card.data;
  const linked = own?.pulls ?? current?.pulls.filter(p => p.thread_ids?.includes(t.id)) ?? [];
  const history = current?.history?.filter(p => p.thread_ids?.includes(t.id)) ?? [];
  const pulls = [...history, ...linked].filter(p => p.repo.includes("/")).reverse();
  const base = useDiffBase(t.id);
  const diff = useThreadDiff(t.id, base, { enabled: shown && t.local && features.git, refetchInterval: shown ? 5000 : false });
  // The environment the thread runs in, which may be a peer of this node.
  const mesh = useMesh({ staleTime: 60_000, enabled: shown });
  const self = node.data?.node;
  const env = self && t.node_id === self.id ? self : mesh.data?.peers.find((p) => p.id === t.node_id)?.info.node;
  const where = env?.name ?? mesh.data?.peers.find((p) => p.id === t.node_id)?.name ?? `entorno ${t.node_id.slice(0, 8)}`;
  const [envMenuOpen, setEnvMenuOpen] = useState(false);
  const [clonePrompt, setClonePrompt] = useState<{ nodeId: string; nodeName: string } | null>(null);
  const [branchPrompt, setBranchPrompt] = useState<{ nodeId: string; nodeName: string; branch: string; existingPath: string; canRemoveWorktree: boolean; mainDirty: boolean } | null>(null);
  const [migrateNotice, setMigrateNotice] = useState<{ text: string; tone: "info" | "warn" } | null>(null);
  useEffect(() => { setEnvMenuOpen(false); setClonePrompt(null); setBranchPrompt(null); }, [t.id, shown]);
  useEffect(() => { setMigrateNotice(null); }, [t.id]);
  const allNodes = [
    ...(self ? [{ id: self.id, name: self.name, icon: self.icon, os: self.os, online: true }] : []),
    ...(mesh.data?.peers ?? []).map((p) => ({
      id: p.id,
      name: p.info.node?.name ?? p.name,
      icon: p.info.node?.icon,
      os: p.info.node?.os,
      online: p.connected && !p.disabled && !p.revoked && !p.incompatible,
    })),
  ];
  const destinations = allNodes.filter(n => n.online && n.id !== t.node_id);
  const canSwitchEnv = destinations.length > 0;
  useEffect(() => { if (!canSwitchEnv) setEnvMenuOpen(false); }, [canSwitchEnv]);
  const migrate = useMigrateThread(t.id, {
    onSuccess: (res) => {
      setEnvMenuOpen(false);
      setClonePrompt(null);
      setBranchPrompt(null);
      if (res.derived_branch) {
        setMigrateNotice({
          text: `Migrado en la rama derivada "${res.thread.branch}" porque la rama original ya estaba abierta en destino.`,
          tone: "warn",
        });
      } else if (res.isolated_due_to_dirty) {
        setMigrateNotice({
          text: "Migrado en un worktree aislado porque el repositorio en destino tenía cambios sin commitear.",
          tone: "warn",
        });
      } else {
        const parts = ["Hilo migrado"];
        if (res.cloned_repo) parts.push("repo clonado");
        parts.push(res.native_session ? "sesión nativa" : "historial portable");
        setMigrateNotice({ text: `${parts[0]} (${parts.slice(1).join(" · ")}).`, tone: "info" });
      }
      qc.invalidateQueries({ queryKey: qk.thread(t.id) });
      qc.invalidateQueries({ queryKey: qk.threads("all") });
      qc.invalidateQueries({ queryKey: qk.threadDiff(t.id, base) });
      qc.invalidateQueries({ queryKey: qk.threadServices(t.id) });
    },
    onError: (err, vars) => {
      if (err instanceof ApiError && err.code === "repository_not_cloned" && !vars.clone_if_missing) {
        const target = allNodes.find((n) => n.id === vars.target_node_id);
        setClonePrompt({ nodeId: vars.target_node_id, nodeName: target?.name ?? vars.target_node_id.slice(0, 8) });
        return;
      }
      if (err instanceof ApiError && err.code === "conflict" && err.params?.reason === "branch_in_use" && !vars.branch_conflict) {
        const target = allNodes.find((n) => n.id === vars.target_node_id);
        setBranchPrompt({
          nodeId: vars.target_node_id,
          nodeName: target?.name ?? vars.target_node_id.slice(0, 8),
          branch: String(err.params.branch ?? t.branch ?? ""),
          existingPath: String(err.params.existing_path ?? ""),
          canRemoveWorktree: Boolean(err.params.can_remove_worktree),
          mainDirty: Boolean(err.params.main_dirty),
        });
      }
    },
  });
  const stat = diff.data ? diffStat(diff.data.diff) : undefined;
  const usage = node.data?.usage[t.provider] ?? [];
  const splitQuota = t.provider === "antigravity" && usage.length === 4 &&
    antigravityKinds.every(kind => usage.some(w => w.kind === kind));
  return (
    <div ref={wrap} className="shrink-0">
      <button type="button" onClick={toggle} title="Información del hilo" aria-label="Información del hilo" aria-expanded={shown}
        className={headerButton(shown)}>
        <Icon icon={Info} className="size-4 max-sm:size-5" />
        {activeSubscriptions > 0 && <span aria-hidden="true" className="absolute right-1 top-1 size-1.5 rounded-full bg-accent-mark max-sm:right-2.5 max-sm:top-2.5" />}
      </button>
      {managing === t.id && <ThreadAutomations thread={t} pulls={pulls} onClose={() => setManaging(undefined)} />}
      {shown && (
        <div ref={panel} role="region" aria-label="Información del hilo" className={`popup notif-in fixed z-30 ${headerCardHeight} w-80 overflow-y-auto overscroll-contain divide-y divide-slate-200 py-1 dark:divide-border`}>
          {heading}
          <div className="pb-1">
            <div className="flex items-center">
              {canSwitchEnv ? (
                <button type="button" onClick={() => { setEnvMenuOpen((v) => !v); setClonePrompt(null); setBranchPrompt(null); setMigrateNotice(null); migrate.reset(); }}
                  aria-expanded={envMenuOpen} title="Cambiar entorno del hilo"
                  className={`${actionRow} min-w-0 flex-1`}>
                  <span className="flex shrink-0 items-center text-slate-500 dark:text-muted"><EnvIcon icon={env?.icon} os={env?.os} name={where} className="size-4" /></span>
                  <span className="min-w-0 flex-1 truncate">{where}</span>
                  <Icon icon={CaretDown} className={`size-3.5 shrink-0 text-slate-500 dark:text-muted transition-transform duration-200 ${envMenuOpen ? "" : "-rotate-90"}`} />
                </button>
              ) : (
                <div className={`${row} min-w-0 flex-1`}>
                  <span className="flex shrink-0 items-center text-slate-500 dark:text-muted"><EnvIcon icon={env?.icon} os={env?.os} name={where} className="size-4" /></span>
                  <span className="min-w-0 flex-1 truncate">{where}</span>
                </div>
              )}
              {features.workspace && t.worktree && <button type="button" onClick={() => copyText(t.worktree)} title={`Copiar la carpeta: ${t.worktree}`} aria-label="Copiar la carpeta"
                className="mr-2.5 grid size-6 shrink-0 place-items-center rounded-lg text-slate-500 hover:bg-slate-100 dark:text-muted dark:hover:bg-raised"><Icon icon={Copy} className="size-3.5" /></button>}
            </div>
            <DetailExpansion expanded={envMenuOpen}>
              <div className="mx-2.5 py-1 [overflow-wrap:anywhere]">
                <div className="px-1.5 py-1.5 text-xs font-medium text-slate-600 dark:text-text-secondary">Migrar hilo a otro entorno</div>
                {t.running && <p className="px-1.5 pb-1 text-xs text-warning-text">Espera a que termine el turno actual para migrar.</p>}
                {destinations.map(n => (
                  <button key={n.id} type="button" disabled={t.running || migrate.isPending}
                    title={t.running || migrate.isPending ? n.name : `Migrar hilo a ${n.name}`}
                    onClick={() => { setClonePrompt(null); setBranchPrompt(null); migrate.mutate({ target_node_id: n.id }); }}
                    className={`${interactiveRow} w-full disabled:opacity-60`}>
                    <EnvIcon icon={n.icon} os={n.os} name={n.name} className="size-4 shrink-0 text-slate-500 dark:text-muted" />
                    <span className="min-w-0 flex-1 truncate">{n.name}</span>
                  </button>
                ))}
                {migrate.isPending && (
                  <p className="px-1.5 pt-1.5 text-xs text-slate-500 dark:text-muted">
                    {migrate.variables?.clone_if_missing ? "Clonando repositorio y migrando hilo…" : "Migrando hilo…"}
                  </p>
                )}
                {clonePrompt && !migrate.isPending && (
                  <div className="mt-1.5 rounded-lg border border-warning-border bg-warning-subtle p-2 text-xs text-warning-text">
                    <p><strong>{clonePrompt.nodeName}</strong> no tiene este repositorio clonado. ¿Quieres clonarlo ahora y migrar el hilo?</p>
                    <div className="mt-2 flex flex-wrap items-center gap-1.5">
                      <button type="button" onClick={() => { const id = clonePrompt.nodeId; setClonePrompt(null); migrate.mutate({ target_node_id: id, clone_if_missing: true }); }}
                        className="rounded-md bg-slate-900 px-2.5 py-1 font-medium text-white hover:bg-slate-800 dark:bg-accent dark:hover:bg-accent-hover">
                        Clonar y migrar
                      </button>
                      <button type="button" onClick={() => { setClonePrompt(null); migrate.reset(); }}
                        className="rounded-md px-2 py-1 text-slate-600 hover:bg-slate-200/60 dark:text-text-secondary dark:hover:bg-raised">
                        Cancelar
                      </button>
                    </div>
                  </div>
                )}
                {branchPrompt && !migrate.isPending && (
                  <div className="mt-1.5 rounded-lg border border-warning-border bg-warning-subtle p-2 text-xs text-warning-text">
                    <p>
                      La rama <strong>{branchPrompt.branch}</strong> ya está abierta en <strong>{branchPrompt.nodeName}</strong>
                      {branchPrompt.existingPath ? ` (${branchPrompt.existingPath})` : ""}
                      {branchPrompt.mainDirty ? " con cambios sin commitear" : ""}.
                    </p>
                    <div className="mt-2 flex flex-wrap items-center gap-1.5">
                      {!branchPrompt.mainDirty && (
                        <button type="button" onClick={() => { const id = branchPrompt.nodeId; setBranchPrompt(null); migrate.mutate({ target_node_id: id, branch_conflict: "remove_worktree" }); }}
                          className="rounded-md bg-slate-900 px-2.5 py-1 font-medium text-white hover:bg-slate-800 dark:bg-accent dark:hover:bg-accent-hover">
                          {branchPrompt.canRemoveWorktree ? "Eliminar worktree y migrar" : "Liberar rama y migrar"}
                        </button>
                      )}
                      <button type="button" onClick={() => { const id = branchPrompt.nodeId; setBranchPrompt(null); migrate.mutate({ target_node_id: id, branch_conflict: "new_branch" }); }}
                        className={branchPrompt.mainDirty
                          ? "rounded-md bg-slate-900 px-2.5 py-1 font-medium text-white hover:bg-slate-800 dark:bg-accent dark:hover:bg-accent-hover"
                          : "rounded-md border border-slate-300 px-2 py-1 font-medium hover:bg-slate-200/60 dark:border-border dark:hover:bg-raised"}>
                        Crear rama derivada
                      </button>
                      <button type="button" onClick={() => { setBranchPrompt(null); migrate.reset(); }}
                        className="rounded-md px-2 py-1 text-slate-600 hover:bg-slate-200/60 dark:text-text-secondary dark:hover:bg-raised">
                        Cancelar
                      </button>
                    </div>
                  </div>
                )}
                {migrate.error && !clonePrompt && !branchPrompt && (
                  <p className="px-1.5 pt-1.5 text-xs text-danger-text">{migrate.error.message}</p>
                )}
              </div>
            </DetailExpansion>
            {migrateNotice && (
              <div className={`relative mx-2.5 mb-1 rounded-lg py-1.5 pl-2.5 pr-7 text-xs ${migrateNotice.tone === "warn" ? "bg-warning-subtle text-warning-text" : "bg-success-subtle text-success-text"}`}>
                {migrateNotice.text}
                <button type="button" onClick={() => setMigrateNotice(null)} aria-label="Cerrar aviso" title="Cerrar"
                  className="absolute right-1.5 top-1.5 grid size-5 place-items-center rounded opacity-70 hover:bg-black/5 hover:opacity-100 dark:hover:bg-white/10">
                  <Icon icon={X} className="size-3" />
                </button>
              </div>
            )}
          </div>
          {features.git && <div className="flex flex-col pb-1">
            <div className={row}><Icon icon={GitBranch} className="size-4 shrink-0 text-slate-500 dark:text-muted" /><span className="min-w-0 flex-1 truncate font-medium">{t.branch || "Sin rama"}</span></div>
            {pulls.length > 0 && <div className="px-2.5">
              <DetailList key={t.id} items={pulls} limit={1} renderRow={(pr, visible) => (
                <ThreadPull key={`${t.id}/${pr.repo}#${pr.number}/${pr.state}`} pr={pr} history={history.includes(pr)} visible={visible} />
              )} />
            </div>}
            {t.local && <button type="button" onClick={toggleDiff} aria-pressed={showingDiff} title={showingDiff ? "Cerrar los cambios" : "Ver los cambios al lado"}
              className={`${actionRow} ${showingDiff ? "bg-slate-100 dark:bg-raised" : ""}`}><Icon icon={GitDiff} className="size-4 shrink-0 text-slate-500 dark:text-muted" /><span className="font-medium">Cambios</span>
              {diff.data?.base && diff.data.base !== "HEAD" && <span className="min-w-0 truncate text-xs text-slate-500 dark:text-muted">contra {diff.data.base}</span>}
              <span className="flex-1" />
              {stat ? <span className="shrink-0 tabular-nums"><span className="text-success-text">+{stat.add.toLocaleString("es-ES")}</span> <span className="text-danger-text">-{stat.del.toLocaleString("es-ES")}</span></span> : <span className="text-xs text-slate-400">…</span>}
            </button>}
          </div>}
          <div key={t.id} className="empty:hidden">
            {features.terminal && !!serviceRows.length && <DetailSection title="Servidores" count={serviceRows.length} defaultOpen>
              {serviceRows.map(({ service: s, leaving }) => {
                const names: Record<string, string> = { postgresql: "postgres", redis: "redis", mysql: "mysql", mongodb: "mongodb", vite: "vite", next: "next", docker: "docker" };
                const local = ["127.0.0.1", "::1", "0.0.0.0", "::"].includes(s.address) || s.address.startsWith("127.");
                const address = `${local ? "localhost" : s.address.includes(":") ? `[${s.address}]` : s.address}:${s.port}`;
                const name = names[s.kind] ?? s.command.split(" ")[0]?.split("/").pop()?.replace(/\d+(\.\d+)*$/, "") ?? "proceso";
                const ServiceIcon = ["postgresql", "redis", "mysql", "mongodb"].includes(s.kind) ? Database : Globe;
                const link = local && self?.id === t.node_id && !["postgresql", "redis", "mysql", "mongodb"].includes(s.kind);
                return <div key={`${s.pid}:${s.address}:${s.port}`} className={`${leaving ? "service-out" : "notif-in"} group flex items-center gap-2.5 rounded-lg px-1.5 py-1.5 hover:bg-slate-100 dark:hover:bg-raised`}>
                  <Icon icon={ServiceIcon} className="size-4 shrink-0 text-slate-500 dark:text-muted" />
                  <div className="flex min-w-0 flex-1 items-baseline gap-2" title={s.command}>
                    {link ? <a href={`http://${address}`} target="_blank" rel="noreferrer" className="block truncate text-sm font-semibold">{address}</a> : <div className="truncate text-sm font-semibold">{address}</div>}
                    <div className="truncate text-xs text-slate-500 dark:text-muted">{name}</div>
                  </div>
                  <button type="button" aria-label={`Parar ${address}`} title="Parar" onClick={() => stopService.mutate(s.pid)} disabled={stopService.isPending} className="grid size-6 shrink-0 place-items-center rounded [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover:opacity-100 focus:opacity-100"><span className="size-2.5 rounded-[2px] bg-danger" /></button>
                </div>;
              })}
              {stopService.error && <p className="px-1.5 text-xs text-danger-text">{stopService.error.message}</p>}
            </DetailSection>}
            {subscriptions.length > 0 && <DetailSection title="Automatizaciones" count={subscriptions.length} defaultOpen>
              {subscriptions.map((a) => (
                <button key={a.id} type="button" onClick={() => setManaging(t.id)} className="flex w-full items-center gap-2.5 rounded-lg px-1.5 py-1.5 text-left hover:bg-slate-100 dark:hover:bg-raised">
                  <Icon icon={ClockClockwise} className="size-4 shrink-0 text-slate-500 dark:text-muted" />
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-sm font-medium">{a.name}</div>
                    <div className="truncate text-xs text-slate-500 dark:text-muted">
                      {a.status === "active" ? "Activa" : a.status === "paused" ? "En pausa" : "Finalizada"}
                      {a.created_by === "agent" ? " · Agente" : ""}
                    </div>
                  </div>
                </button>
              ))}
            </DetailSection>}
            <RelatedConversations threadId={t.id} shown={shown} includeSides={!t.side_of && !t.parent_id} />
            <Subagents threadId={t.id} shown={shown} />
          </div>
          {usage.length > 0 && <div className="grid gap-y-1 px-2.5 py-1">
            {usage.map((w) => {
              const left = Math.max(0, 100 - Math.round(w.utilization * 100));
              const pace = expectedRemaining({ resets_at: windowReset(w), window_minutes: windowMinutes(w) || null });
              return (
                <div key={w.kind} className="grid grid-cols-[4.125rem_minmax(0,1fr)_2.6875rem] items-center rounded-md px-1.5 py-1.5 text-xs transition-colors hover:bg-slate-100 dark:hover:bg-raised"
                  onMouseEnter={(e) => setHover({ el: e.currentTarget, w })} onMouseLeave={() => setHover(null)}>
                  <UsageLabel window={w} splitQuota={splitQuota} />
                  <div className="relative h-1 rounded bg-slate-200 dark:bg-hover"><div className="h-full rounded bg-slate-700 dark:bg-text" style={{ width: `${left}%` }} />{pace !== null && <PaceMark pace={pace} className="bg-white" />}</div>
                  <span className="text-right tabular-nums">{left} %</span>
                </div>
              );
            })}
          </div>}
          {hover && <HoverCard anchor={hover.el} side="left" edge={panel.current} gap={12}><WindowCard w={hover.w} /></HoverCard>}
        </div>
      )}
    </div>
  );
}

const antigravityKinds = [
  "gemini-models-5h", "gemini-models-weekly",
  "claude-and-gpt-models-5h", "claude-and-gpt-models-weekly",
];

function UsageLabel({ window: w, splitQuota }: { window: UsageWindow; splitQuota: boolean }) {
  const full = windowLabel(w);
  const extra = splitQuota && w.kind.startsWith("claude-and-gpt-models-");
  const minutes = windowMinutes(w);
  const period = minutes === 300 ? "5 horas" : minutes === 10080 ? "Semanal" : full;
  return (
    <span className="flex min-w-0 items-center gap-0.5 pr-3.5 text-slate-500 dark:text-muted">
      <span className="sr-only">{full}</span>
      <span aria-hidden className="truncate">{extra ? "Claude/GPT" : period}</span>
      {extra && <span aria-hidden className="shrink-0">{w.kind.endsWith("-5h") ? "5h" : "7d"}</span>}
    </span>
  );
}

// until formats the time to reset: hours and minutes, or days and hours.
function until(iso: string | null) {
  if (!iso) return "";
  const ms = Date.parse(iso) - Date.now();
  if (!Number.isFinite(ms)) return "";
  const min = Math.max(0, Math.round(ms / 60_000));
  const d = Math.floor(min / 1440), h = Math.floor((min % 1440) / 60);
  return d ? `${d} d ${h} h` : `${h} h ${min % 60} min`;
}

// WindowCard details one limit on hover: what is left, when it resets and
// whether the spending keeps pace with the time left in the window.
function WindowCard({ w }: { w: UsageWindow }) {
  const left = Math.max(0, 100 - Math.round(w.utilization * 100));
  const pace = expectedRemaining({ resets_at: windowReset(w), window_minutes: windowMinutes(w) || null });
  const reset = until(windowReset(w));
  const date = new Date(w.resets_at);
  const at = windowMinutes(w) > 0 && windowMinutes(w) <= 1440
    ? date.toLocaleTimeString("es-ES", { hour: "2-digit", minute: "2-digit" })
    : date.toLocaleString("es-ES", { weekday: "short", hour: "2-digit", minute: "2-digit" });
  // pace is the share that should be left if usage were spread evenly over
  // the window: the share of its time still to go. Within ±5 points is on pace.
  const status = pace === null ? null
    : left > pace + 5 ? { text: "Buen ritmo", tone: "text-success-text" }
    : left < pace - 5 ? { text: "Sobreusando el modelo", tone: "text-danger-text" }
    : { text: "Al ritmo", tone: "" };
  return (
    <div className="max-w-[min(20rem,85vw)] space-y-0.5 text-left [overflow-wrap:anywhere]">
      <div className="font-medium">{windowLabel(w)}: queda {left} %</div>
      {reset && <div className="opacity-70">Se reinicia en {reset} · {at}</div>}
      {status && pace !== null && <div><span className={status.tone}>{status.text}</span><span className="opacity-70"> · debería quedar {Math.round(pace)} %</span></div>}
    </div>
  );
}
