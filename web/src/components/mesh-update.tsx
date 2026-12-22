import { ArrowCircleUp, ArrowSquareOut, CaretUp, Check, CircleNotch } from "@phosphor-icons/react";
import { Icon } from "./icon";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { type NodeUpdate, type ReleaseInfo, type ReleaseNote } from "../api/client";
import { qk } from "../api/queries/keys";
import { useMeshUpdates as useMeshUpdatesQuery, useUpdateMesh } from "../api/queries/settings";
import { createPortal } from "react-dom";

interface DesktopUpdateEvent {
  phase: "verify" | "restart";
  percent: number;
  transferred?: number;
  total?: number;
}

interface UpdateStep {
  id: string;
  label: string;
  detail?: string;
  status: string;
}

type DesktopBridge = {
  onUpdateProgress?: (cb: (e: DesktopUpdateEvent) => void) => () => void;
};

const MANUAL_STEP = "manual";
const MANUAL_URL_PREFIX = "https://github.com/migueel15/dory/releases/tag/";

function manualOf(n: NodeUpdate): UpdateStep | null {
  return n.status?.progress?.steps?.find((s) => s.id === MANUAL_STEP) ?? null;
}

// What a node has to update: its core and the harnesses with a newer release.
// On a macOS desktop app the core step is manual instead of automatic.
function pendingOf(n: NodeUpdate) {
  const st = n.status;
  if (!st) return { core: false, providers: [] as string[], manual: null as UpdateStep | null };
  const manual = manualOf(n);
  return {
    core: st.available && !manual,
    providers: st.providers.filter((p) => p.available).map((p) => `${p.name} ${p.current} → ${p.latest}`),
    manual,
  };
}

// pickRelease returns the richest ReleaseInfo among nodes with an available core update.
export function pickRelease(nodes: NodeUpdate[]): { release: ReleaseInfo; current?: string; latest?: string; channel?: string } | null {
  let best: { release: ReleaseInfo; current?: string; latest?: string; channel?: string } | null = null;
  for (const n of nodes) {
    const st = n.status;
    if (!st?.available || !st.release) continue;
    const count = st.release.notes?.length ?? 0;
    const bestCount = best?.release.notes?.length ?? -1;
    if (!best || count > bestCount) {
      best = { release: st.release, current: st.current, latest: st.latest, channel: st.channel };
    }
  }
  return best;
}

const NOTE_BADGE: Record<string, { label: string; cls: string }> = {
  feat: {
    label: "Nuevo",
    cls: "bg-blue-50 text-blue-700 ring-1 ring-inset ring-blue-600/15 dark:bg-blue-500/15 dark:text-blue-300 dark:ring-blue-400/20",
  },
  fix: {
    label: "Corrección",
    cls: "bg-amber-50 text-amber-700 ring-1 ring-inset ring-amber-600/15 dark:bg-amber-500/15 dark:text-amber-300 dark:ring-amber-400/20",
  },
  perf: {
    label: "Mejora",
    cls: "bg-emerald-50 text-emerald-700 ring-1 ring-inset ring-emerald-600/15 dark:bg-emerald-500/15 dark:text-emerald-300 dark:ring-emerald-400/20",
  },
};

// ReleaseNotesList renders the highlights of a release in a compact, scannable list.
export function ReleaseNotesList({ notes, max, compact, lockHeightOnExpand }: { notes?: ReleaseNote[]; max?: number; compact?: boolean; lockHeightOnExpand?: boolean }) {
  const [expanded, setExpanded] = useState(false);
  const [lockedHeight, setLockedHeight] = useState<number | undefined>(undefined);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  if (!notes?.length) return null;
  const hasMore = Boolean(max && notes.length > max);
  const shown = hasMore && !expanded ? notes.slice(0, max) : notes;
  const hidden = notes.length - shown.length;

  const toggle = () => {
    if (!expanded && lockHeightOnExpand && wrapRef.current) {
      setLockedHeight(wrapRef.current.offsetHeight);
    } else {
      setLockedHeight(undefined);
    }
    setExpanded((e) => !e);
  };

  return (
    <div
      ref={wrapRef}
      style={expanded && lockedHeight ? { maxHeight: lockedHeight } : undefined}
      className={expanded && lockedHeight ? "space-y-2 overflow-y-auto overscroll-contain pr-1" : "space-y-2"}
    >
      <ul className={compact ? "space-y-1.5" : "space-y-2"}>
        {shown.map((note, idx) => {
          const badge = note.kind ? NOTE_BADGE[note.kind] : undefined;
          return (
            <li key={`${note.kind ?? "other"}-${idx}`} className="grid grid-cols-[4.25rem_1fr] items-start gap-2.5 text-xs leading-relaxed">
              <span className="mt-0.5 flex justify-start">
                {badge ? (
                  <span className={`inline-flex w-full justify-center rounded px-1.5 py-0.5 text-[10px] font-medium leading-none ${badge.cls}`}>
                    {badge.label}
                  </span>
                ) : (
                  <span className="ml-1 mt-1 size-1.5 rounded-full bg-slate-400 dark:bg-muted" aria-hidden="true" />
                )}
              </span>
              <span className="min-w-0 text-slate-700 dark:text-text">
                {note.scope && <span className="mr-1 font-medium text-slate-500 dark:text-muted">{note.scope}:</span>}
                {note.text}
              </span>
            </li>
          );
        })}
      </ul>
      {hasMore && (
        <button
          type="button"
          onClick={toggle}
          aria-expanded={expanded}
          className="cursor-pointer text-[11px] font-medium text-slate-500 transition-colors hover:text-slate-900 dark:text-muted dark:hover:text-text"
        >
          {expanded
            ? "Mostrar menos"
            : `Ver ${hidden} ${hidden === 1 ? "cambio más" : "cambios más"}`}
        </button>
      )}
    </div>
  );
}

// useMeshUpdates reads the update state of every connected node; it polls
// faster while one of them is updating.
export function useMeshUpdates(enabled = true) {
  return useMeshUpdatesQuery({
    enabled,
    refetchInterval: (q) => (q.state.data?.some((n) => n.status?.state === "updating") ? 1_000 : 5 * 60_000),
  });
}

// Card anchored outside the sidebar with a consistent gap so it never overlaps
// the sidebar itself, and growing upward with a bottom margin.
function UpdateCard({ anchor, variant = "popover", children }: { anchor: HTMLElement | null; variant?: "tooltip" | "popover"; children: React.ReactNode }) {
  const [pos, setPos] = useState<{ left: number; bottom: number; maxHeight: number; maxWidth: number } | null>(null);

  useLayoutEffect(() => {
    if (!anchor) return;
    const update = () => {
      const a = anchor.getBoundingClientRect();
      const sidebar = anchor.closest("aside");
      const edge = sidebar ? sidebar.getBoundingClientRect().right : a.right;
      const gap = variant === "tooltip" ? 10 : 12;
      const margin = 12;
      const left = edge + gap;
      const bottom = Math.max(margin, window.innerHeight - a.bottom);
      const maxHeight = Math.max(140, window.innerHeight - bottom - margin);
      const maxWidth = Math.max(200, window.innerWidth - left - margin);
      setPos({ left, bottom, maxHeight, maxWidth });
    };
    update();
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, [anchor, variant]);

  if (!anchor || !pos) return null;
  const cls =
    variant === "tooltip"
      ? "tip-in pointer-events-none fixed z-[100] max-w-xs rounded-lg bg-slate-900 px-2.5 py-1.5 text-xs text-white shadow-md dark:bg-raised dark:text-text dark:ring-1 dark:ring-border"
      : "notif-in fixed z-[100] w-80 overflow-y-auto overscroll-contain rounded-xl border border-slate-200 bg-white text-xs text-slate-900 shadow-md dark:border-border dark:bg-surface dark:text-text";

  return createPortal(
    <div
      role={variant === "tooltip" ? "tooltip" : "dialog"}
      aria-label={variant === "popover" ? "Actualizaciones de Dory" : undefined}
      style={{ left: pos.left, bottom: pos.bottom, maxHeight: pos.maxHeight, maxWidth: pos.maxWidth }}
      className={cls}
    >
      {children}
    </div>,
    anchor.closest("dialog") ?? document.body,
  );
}

// Circular progress ring shown inside the 32x32 sidebar button.
function ProgressRing({ progress, done }: { progress: number; done?: boolean }) {
  const size = 26;
  const half = size / 2;
  const stroke = 2.25;
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  const pct = Math.max(0, Math.min(100, progress));
  const offset = c * (1 - pct / 100);

  if (done) {
    return (
      <span className="relative inline-flex size-[26px] items-center justify-center">
        <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} className="block">
          <circle cx={half} cy={half} r={r} fill="none" strokeWidth={stroke} className="stroke-emerald-500" />
        </svg>
        <Icon icon={Check} className="absolute size-3 text-emerald-500" aria-hidden="true" />
      </span>
    );
  }

  return (
    <span className="relative inline-flex size-[26px] items-center justify-center">
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} className="block">
        <circle cx={half} cy={half} r={r} fill="none" strokeWidth={stroke} className="stroke-current opacity-20" />
        <circle
          cx={half}
          cy={half}
          r={r}
          fill="none"
          strokeWidth={stroke}
          strokeLinecap="round"
          strokeDasharray={c}
          strokeDashoffset={offset}
          transform={`rotate(-90 ${half} ${half})`}
          className="stroke-blue-500 transition-[stroke-dashoffset] duration-150 ease-out"
        />
        <text
          x={half}
          y={half}
          textAnchor="middle"
          dominantBaseline="central"
          className="fill-current text-[8.5px] font-semibold tabular-nums"
        >
          {Math.round(pct)}
        </text>
      </svg>
    </span>
  );
}

function mergeDesktopProgress(steps: UpdateStep[], percent: number, desktop: DesktopUpdateEvent | null): { steps: UpdateStep[]; percent: number } {
  if (!desktop) return { steps, percent };
  const baseSteps: UpdateStep[] = steps.length
    ? steps.map((s) => ({ ...s }))
    : [
        { id: "download", label: "Descargando actualización", status: "done" },
        { id: "stage", label: "Preparando archivos", status: "done" },
        { id: "verify", label: "Verificando paquete", status: "pending" },
        { id: "restart", label: "Reiniciando Dory", status: "pending" },
      ];

  const markDone = (ids: string[]) => {
    for (const s of baseSteps) if (ids.includes(s.id)) s.status = "done";
  };

  if (desktop.phase === "verify") {
    markDone(["providers", "check", "download", "stage"]);
    const detail = desktop.total && desktop.total > 0
      ? `${((desktop.transferred ?? 0) / (1024 * 1024)).toFixed(1)} / ${(desktop.total / (1024 * 1024)).toFixed(1)} MB · ${desktop.percent}%`
      : `${desktop.percent}%`;
    const verify = baseSteps.find((s) => s.id === "verify");
    if (verify) {
      verify.status = "active";
      verify.detail = detail;
    }
    const overall = 82 + Math.round((Math.min(100, Math.max(0, desktop.percent)) / 100) * 13);
    return { steps: baseSteps, percent: Math.max(percent, overall) };
  }

  markDone(["providers", "check", "download", "stage", "verify"]);
  const restart = baseSteps.find((s) => s.id === "restart");
  if (restart) {
    restart.status = "active";
    restart.detail = "Aplicando cambios…";
  }
  return { steps: baseSteps, percent: 98 };
}

// MeshUpdateButton sits right of the commit in the sidebar. It shows only when
// a connected node, or one of its harnesses, has a newer release (ADR-016).
export function MeshUpdateButton() {
  const qc = useQueryClient();
  const list = useMeshUpdates();
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  const [hover, setHover] = useState(false);
  const [pinned, setPinned] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [desktopProgress, setDesktopProgress] = useState<DesktopUpdateEvent | null>(null);
  const cardRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const bridge = (window as unknown as { doryDesktop?: DesktopBridge }).doryDesktop;
    if (!bridge?.onUpdateProgress) return;
    return bridge.onUpdateProgress((ev) => setDesktopProgress(ev));
  }, []);

  useEffect(() => {
    if (!pinned) return;
    const onDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (anchor?.contains(target) || cardRef.current?.contains(target)) return;
      setPinned(false);
      setConfirming(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      setPinned(false);
      setConfirming(false);
    };
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey, true);
    };
  }, [pinned, anchor]);

  const nodes = list.data ?? [];
  const rows = nodes.map((n) => ({ n, p: pendingOf(n) })).filter((r) => r.p.core || r.p.providers.length || r.p.manual);
  const manualRows = rows.filter((r) => r.p.manual);
  const autoRows = rows.filter((r) => r.p.core || r.p.providers.length > 0);
  const hasManual = manualRows.length > 0;
  const autoHasCore = autoRows.some((r) => r.p.core);
  const updatingNode = nodes.find((n) => n.status?.state === "updating");
  const working = Boolean(updatingNode) || desktopProgress !== null;
  const providers = rows.some((r) => r.p.providers.length > 0);
  const release = pickRelease(nodes);
  const run = useUpdateMesh({ providers, force: false }, {
    onSuccess: (data) => qc.setQueryData(qk.meshUpdate(), data),
  });

  if (!rows.length && !working) return null;

  const busy = working || run.isPending;

  const nodeErrors = nodes.flatMap((n) => {
    const manual = manualOf(n);
    const messages = [n.error, n.status?.error].filter((m): m is string => Boolean(m));
    const filtered = messages.filter((m) => !(manual && (m === manual.label || m.startsWith(manual.label))));
    return Array.from(new Set(filtered)).map((message, i) => ({ key: `${n.node}-${i}`, name: n.name, message }));
  });

  const rawSteps: UpdateStep[] = updatingNode?.status?.progress?.steps ?? [];
  const rawPercent = updatingNode?.status?.progress?.percent ?? 0;
  const { steps, percent } = mergeDesktopProgress(rawSteps, rawPercent, desktopProgress);
  const activeStep = steps.find((s) => s.status === "active");

  const targets = hasManual ? autoRows : rows;
  const activeTurns = hasManual
    ? targets.reduce((a, r) => a + (r.n.status?.active_turns ?? 0), 0)
    : nodes.reduce((a, n) => a + (n.status?.active_turns ?? 0), 0);
  const confirmMessage = hasManual
    ? autoHasCore
      ? "Los nodos que lo necesiten se reiniciarán al terminar."
      : "Los cambios se aplican al terminar."
    : "Cada nodo se reiniciará al terminar.";

  const confirmAuto = () => {
    if (busy) return;
    setConfirming(false);
    setExpanded(false);
    run.mutate();
  };

  const togglePopover = () => {
    setHover(false);
    setPinned((p) => {
      if (p) setConfirming(false);
      return !p;
    });
  };

  const tooltipText = busy
    ? `${activeStep ? activeStep.label : "Actualizando"} · ${Math.round(percent)}%`
    : release?.latest
      ? `Nueva versión disponible · ${release.latest}`
      : "Actualización disponible";

  return (
    <>
      <button
        ref={setAnchor}
        type="button"
        aria-label={busy ? "Actualizando Dory" : "Ver novedades y actualizar"}
        aria-expanded={pinned}
        onMouseEnter={() => setHover(true)}
        onMouseLeave={() => setHover(false)}
        onFocus={() => setHover(true)}
        onBlur={() => setHover(false)}
        onClick={togglePopover}
        className={`relative grid size-10 shrink-0 place-items-center rounded-lg text-slate-900 transition-colors hover:bg-slate-100 dark:text-text dark:hover:bg-raised ${
          pinned ? "bg-slate-100 dark:bg-raised" : ""
        }`}
      >
        {busy ? (
          <ProgressRing progress={percent} />
        ) : (
          <span className="relative inline-flex">
            <Icon icon={ArrowCircleUp} className="size-6" aria-hidden="true" />
            <span className="absolute right-0 top-0 size-2 rounded-full bg-blue-500 ring-2 ring-slate-100 dark:ring-surface" aria-hidden="true" />
          </span>
        )}
      </button>

      {!pinned && hover && (
        <UpdateCard anchor={anchor} variant="tooltip">
          <span>{tooltipText}</span>
        </UpdateCard>
      )}

      {pinned && (
        <UpdateCard anchor={anchor} variant="popover">
          <div ref={cardRef}>
            {busy ? (
              <div className="overflow-hidden">
                {steps.length > 0 && (
                  <div
                    className={`grid transition-[grid-template-rows,opacity] duration-200 ease-out ${
                      expanded ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0"
                    }`}
                  >
                    <div className="overflow-hidden">
                      <ul className="space-y-2 border-b border-slate-100 px-3.5 py-3 dark:border-border">
                        {steps.map((step) => (
                          <li key={step.id} className="flex items-start gap-2">
                            <span className="mt-0.5 grid size-3.5 shrink-0 place-items-center">
                              {step.status === "done" ? (
                                <Icon icon={Check} className="size-3 text-emerald-500" aria-hidden="true" />
                              ) : step.status === "active" ? (
                                <Icon icon={CircleNotch} className="size-3 animate-spin text-blue-500" aria-hidden="true" />
                              ) : (
                                <span className="size-1.5 rounded-full bg-slate-300 dark:bg-muted/40" />
                              )}
                            </span>
                            <div className="min-w-0 flex-1">
                              <div className={step.status === "pending" ? "text-slate-400 dark:text-muted/60" : step.status === "done" ? "text-slate-500 dark:text-muted" : "font-medium"}>
                                {step.label}
                              </div>
                              {step.detail && step.status !== "pending" && (
                                <div className="truncate text-[11px] text-slate-500 tabular-nums dark:text-muted">{step.detail}</div>
                              )}
                            </div>
                          </li>
                        ))}
                      </ul>
                    </div>
                  </div>
                )}

                <button
                  type="button"
                  onClick={() => steps.length > 0 && setExpanded((e) => !e)}
                  aria-expanded={expanded}
                  className="flex w-full cursor-pointer flex-col gap-2 px-3.5 py-3 text-left transition-colors hover:bg-slate-50 dark:hover:bg-raised"
                >
                  <div className="flex w-full items-center justify-between gap-2">
                    <span className="truncate font-medium">
                      {activeStep ? activeStep.label : "Actualizando…"}
                    </span>
                    <span className="flex shrink-0 items-center gap-1 text-slate-500 tabular-nums dark:text-muted">
                      <span>{Math.round(percent)}%</span>
                      {steps.length > 0 && (
                        <Icon icon={CaretUp}
                          className={`size-3 transition-transform duration-200 ease-out ${expanded ? "rotate-180" : ""}`}
                          aria-hidden="true"
                        />
                      )}
                    </span>
                  </div>

                  <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-100 dark:bg-raised">
                    <div
                      className="h-full rounded-full bg-blue-500 transition-[width] duration-150 ease-out"
                      style={{ width: `${Math.round(percent)}%` }}
                    />
                  </div>
                </button>
              </div>
            ) : (
              <div>
                <div className="flex items-center justify-between gap-2 border-b border-slate-100 px-3.5 py-2.5 dark:border-border">
                  <div className="min-w-0 truncate font-semibold text-slate-900 dark:text-text">
                    {release?.release.title || release?.release.tag || "Nueva versión"}
                  </div>
                  {release?.release.url && (
                    <a
                      href={release.release.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      title="Ver cambios en GitHub"
                      className="inline-flex shrink-0 items-center gap-1 rounded-md px-1.5 py-1 text-[11px] font-medium text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-900 dark:text-muted dark:hover:bg-raised dark:hover:text-text"
                    >
                      Notas
                      <Icon icon={ArrowSquareOut} className="size-3" aria-hidden="true" />
                    </a>
                  )}
                </div>

                {!!release?.release.notes?.length && (
                  <div className="border-b border-slate-100 px-3.5 py-3 dark:border-border">
                    <div className="mb-2 text-[11px] font-medium uppercase tracking-wide text-slate-400 dark:text-muted">
                      Novedades
                    </div>
                    <ReleaseNotesList notes={release.release.notes} max={5} compact lockHeightOnExpand />
                  </div>
                )}

                <div className="space-y-2.5 px-3.5 py-3">
                  {manualRows.map(({ n, p }) => (
                    <div key={`manual-${n.node}`} className="space-y-1 rounded-lg bg-slate-50 p-2.5 dark:bg-raised">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-medium">{n.name}</span>
                        {(n.status?.available || p.core) && (
                          <span className="font-mono text-[11px] text-slate-500 dark:text-muted">
                            {n.status?.current} → {n.status?.latest}
                          </span>
                        )}
                      </div>
                      {p.manual && <p className="text-[11px] leading-relaxed text-slate-600 dark:text-muted">{p.manual.label}</p>}
                      {p.manual?.detail?.startsWith(MANUAL_URL_PREFIX) && (
                        <a
                          href={p.manual.detail}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 font-medium text-blue-600 underline underline-offset-2 hover:text-blue-500 dark:text-blue-400 dark:hover:text-blue-300"
                        >
                          Descargar para Mac
                          <Icon icon={ArrowSquareOut} className="size-3" aria-hidden="true" />
                        </a>
                      )}
                    </div>
                  ))}

                  {autoRows.length > 0 && (
                    <div className="space-y-2">
                      <div className="space-y-1">
                        {autoRows.map(({ n, p }) => (
                          <div key={`auto-${n.node}`} className="flex items-baseline justify-between gap-2 text-[11px]">
                            <span className="truncate font-medium text-slate-700 dark:text-text">{n.name}</span>
                            <span className="shrink-0 truncate text-slate-500 dark:text-muted">
                              {p.core
                                ? `Dory ${n.status?.current} → ${n.status?.latest}`
                                : p.providers.join(", ")}
                            </span>
                          </div>
                        ))}
                      </div>
                      {confirming ? (
                        <div className="space-y-2 rounded-lg border border-slate-200 bg-slate-50 p-2.5 dark:border-border dark:bg-raised/60">
                          <p className="text-[11px] leading-relaxed text-slate-600 dark:text-muted">
                            {confirmMessage}
                            {activeTurns > 0 && ` Los nodos con turnos en marcha (${activeTurns}) se saltarán.`}
                          </p>
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => setConfirming(false)}
                              className="flex-1 cursor-pointer rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-100 dark:border-border dark:bg-surface dark:text-text dark:hover:bg-raised"
                            >
                              Cancelar
                            </button>
                            <button
                              type="button"
                              onClick={confirmAuto}
                              disabled={busy}
                              className="flex-1 cursor-pointer rounded-md bg-blue-600 px-2.5 py-1.5 text-xs font-medium text-white transition-colors hover:bg-blue-500 disabled:cursor-default disabled:opacity-50"
                            >
                              Confirmar
                            </button>
                          </div>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setConfirming(true)}
                          disabled={busy}
                          className="flex w-full cursor-pointer items-center justify-center gap-1.5 rounded-lg bg-blue-600 px-3 py-2 text-xs font-medium text-white transition-colors hover:bg-blue-500 disabled:cursor-default disabled:opacity-50"
                        >
                          <Icon icon={ArrowCircleUp} className="size-4" aria-hidden="true" />
                          {hasManual
                            ? autoHasCore
                              ? "Actualizar nodos automáticos"
                              : "Actualizar proveedores"
                            : autoRows.length === 1
                              ? "Actualizar ahora"
                              : `Actualizar ${autoRows.length} nodos`}
                        </button>
                      )}
                    </div>
                  )}
                </div>
              </div>
            )}
            {run.error && <div className="px-3.5 pb-3 text-red-600 dark:text-red-400">{(run.error as Error).message}</div>}
            {nodeErrors.map((e) => (
              <div key={e.key} className="px-3.5 pb-3 text-red-600 dark:text-red-400">
                <span className="font-medium">{e.name}:</span> {e.message}
              </div>
            ))}
          </div>
        </UpdateCard>
      )}
    </>
  );
}
