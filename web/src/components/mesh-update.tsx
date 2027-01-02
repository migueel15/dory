import { ArrowCircleUp, ArrowsClockwise } from "@phosphor-icons/react";
import { useAnchor } from "../lib/anchor";
import { Icon, IconDot } from "./icon";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { type NodeUpdate, type ReleaseInfo, type ReleaseNote } from "../api/client";
import { qk } from "../api/queries/keys";
import { useMeshUpdates as useMeshUpdatesQuery, useUpdateMesh } from "../api/queries/settings";
import { createPortal } from "react-dom";
import { Button, ErrorText } from "./ui";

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
    cls: "bg-info-subtle text-info-text ring-1 ring-inset ring-info-border",
  },
  fix: {
    label: "Corrección",
    cls: "bg-warning-subtle text-warning-text ring-1 ring-inset ring-warning-border",
  },
  perf: {
    label: "Mejora",
    cls: "bg-success-subtle text-success-text ring-1 ring-inset ring-success-border",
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
            <li key={`${note.kind ?? "other"}-${idx}`} className="grid grid-cols-[4.75rem_1fr] items-start gap-3 text-sm">
              <span className="mt-0.5 flex justify-start">
                {badge ? (
                  <span className={`inline-flex w-full justify-center rounded px-1.5 py-1 text-[0.6875rem] font-medium leading-none ${badge.cls}`}>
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
          className="cursor-pointer text-xs font-medium text-slate-500 hover:text-slate-900 dark:text-muted dark:hover:text-text"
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

// ArrowCircleUp drawn by hand, line for line, so that its own circle fills up
// with the progress while the arrow stays as it is.
function ProgressIcon({ progress }: { progress: number }) {
  const c = 2 * Math.PI * 96;
  return (
    <svg viewBox="0 0 256 256" className="size-6" fill="none" stroke="currentColor" strokeWidth="16" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="128" cy="128" r="96" className="opacity-25" />
      <circle cx="128" cy="128" r="96" strokeDasharray={c} strokeDashoffset={c * (1 - Math.min(100, progress) / 100)}
        transform="rotate(-90 128 128)" className="stroke-info transition-[stroke-dashoffset] duration-500 ease-linear motion-reduce:transition-none" />
      <path d="M96 120l32-32 32 32M128 88v80" />
    </svg>
  );
}

// The steps that come after the download.
const INSTALL_STEPS = ["stage", "verify", "restart"];

// progressOf sums the steps of an update up in the two that matter to the
// user: it downloads, and then it installs and restarts.
function progressOf(node: NodeUpdate | undefined, desktop: DesktopUpdateEvent | null) {
  const { steps = [], percent = 0 } = node?.status?.progress ?? {};
  const installing = desktop !== null || steps.some((s) => INSTALL_STEPS.includes(s.id) && s.status !== "pending");
  return {
    installing,
    text: installing ? "Instalando y reiniciando" : "Descargando actualización",
    // The desktop app takes over for the last stretch, with its own events.
    percent: desktop?.phase === "restart" ? 98 : desktop ? Math.max(percent, 82 + Math.round(Math.min(100, Math.max(0, desktop.percent)) * 0.13)) : percent,
  };
}

// MeshUpdateButton is the last icon of the open sidebar's footer, and the first
// of its column while it is folded (compact). It shows only when a connected
// node, or one of its harnesses, has a newer release (ADR-016).
export function MeshUpdateButton({ compact = false }: { compact?: boolean }) {
  const qc = useQueryClient();
  const list = useMeshUpdates();
  const button = useRef<HTMLButtonElement>(null);
  const card = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [desktopProgress, setDesktopProgress] = useState<DesktopUpdateEvent | null>(null);
  const close = () => { setOpen(false); setConfirming(false); };

  useEffect(() => {
    const bridge = (window as unknown as { doryDesktop?: DesktopBridge }).doryDesktop;
    if (!bridge?.onUpdateProgress) return;
    return bridge.onUpdateProgress((ev) => setDesktopProgress(ev));
  }, []);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (!button.current?.contains(target) && !card.current?.contains(target)) close();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      close();
    };
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey, true);
    };
  }, [open]);

  const nodes = list.data ?? [];
  const rows = nodes.map((n) => ({ n, p: pendingOf(n) })).filter((r) => r.p.core || r.p.providers.length || r.p.manual);
  // With several nodes, the slowest one tells how far it is.
  const updatingNode = nodes.filter((n) => n.status?.state === "updating")
    .reduce<NodeUpdate | undefined>((a, n) => (a && (a.status?.progress?.percent ?? 0) <= (n.status?.progress?.percent ?? 0) ? a : n), undefined);
  const working = Boolean(updatingNode) || desktopProgress !== null;
  const shown = rows.length > 0 || working;
  // Once there is nothing left to update, the next release starts closed.
  useEffect(() => { if (!shown) close(); }, [shown]);
  // Folding the sidebar moves the button away from its panel.
  useEffect(close, [compact]);
  useAnchor({ open: open && shown, trigger: button, panel: card, at: compact ? "right-up" : "top-right", gap: 8 });

  const providers = rows.some((r) => r.p.providers.length > 0);
  const release = pickRelease(nodes);
  const run = useUpdateMesh({ providers, force: false }, {
    onSuccess: (data) => qc.setQueryData(qk.meshUpdate(), data),
  });
  const busy = working || run.isPending;
  // The panel closes when the update starts, so a failure opens it again.
  const failed = Boolean(run.error) || nodes.some((n) => n.status?.error);
  const wasBusy = useRef(false);
  useEffect(() => {
    if (wasBusy.current && !busy && failed) setOpen(true);
    wasBusy.current = busy;
  }, [busy, failed]);
  if (!shown) return null;

  const manualRows = rows.filter((r) => r.p.manual);
  const autoRows = rows.filter((r) => r.p.core || r.p.providers.length > 0);
  const hasManual = manualRows.length > 0;
  const autoHasCore = autoRows.some((r) => r.p.core);
  const nodeErrors = nodes.flatMap((n) => {
    const manual = manualOf(n);
    const messages = [n.error, n.status?.error].filter((m): m is string => Boolean(m));
    const filtered = messages.filter((m) => !(manual && (m === manual.label || m.startsWith(manual.label))));
    return Array.from(new Set(filtered)).map((message, i) => ({ key: `${n.node}-${i}`, name: n.name, message }));
  });
  const { installing, text, percent } = progressOf(updatingNode, desktopProgress);
  const activeTurns = (hasManual ? autoRows.map((r) => r.n) : nodes).reduce((a, n) => a + (n.status?.active_turns ?? 0), 0);

  const label = busy
    ? `${text} · ${Math.round(percent)} %`
    : release ? `Nueva versión: ${release.release.title || release.latest}` : "Actualización disponible";
  const toggle = () => { if (open) close(); else setOpen(true); };

  return (
    <>
      <button ref={button} type="button" aria-label={label} title={label} aria-expanded={open} onClick={toggle}
        className={`grid size-10 shrink-0 place-items-center rounded-lg text-slate-900 hover:bg-slate-200/70 dark:text-text dark:hover:bg-raised ${open ? "bg-slate-200/70 dark:bg-raised" : ""}`}>
        {busy && installing ? <Icon icon={ArrowsClockwise} className="size-6 animate-spin motion-reduce:animate-none" aria-hidden="true" /> : busy ? <ProgressIcon progress={percent} /> : (
          <span className="relative inline-flex">
            <Icon icon={ArrowCircleUp} className="size-6" aria-hidden="true" />
            <IconDot tone="info" />
          </span>
        )}
      </button>

      {open && createPortal(
        <div ref={card} role="dialog" aria-label="Actualización de Dory" className={`popup notif-in fixed z-[100] flex ${busy ? "w-72" : "w-96"} max-w-[calc(100vw-1rem)] flex-col overflow-hidden text-sm text-slate-900 dark:text-text`}>
          {busy ? (
            <p className="flex items-baseline justify-between gap-3 px-4 py-3">
              <span role="status" className="min-w-0 truncate">{text}</span>
              <span className="shrink-0 tabular-nums text-slate-500 dark:text-muted">{Math.round(percent)} %</span>
            </p>
          ) : (
            <>
              <div className="flex shrink-0 items-center justify-between gap-3 border-b border-slate-200 px-4 py-3 dark:border-border">
                <h2 className="min-w-0 truncate text-base font-semibold">{release?.release.title || release?.release.tag || "Nueva versión"}</h2>
                {release?.release.url && (
                  <a href={release.release.url} target="_blank" rel="noopener noreferrer" className="shrink-0 text-xs font-medium text-accent-text hover:underline">Ver en GitHub</a>
                )}
              </div>
              <div className="min-h-0 overflow-y-auto">
                {!!release?.release.notes?.length && (
                  <div className="p-4">
                    <ReleaseNotesList notes={release.release.notes} max={5} compact />
                  </div>
                )}
                {manualRows.map(({ n, p }) => (
                  <div key={`manual-${n.node}`} className="space-y-1 border-t border-slate-200 px-4 py-3 dark:border-border">
                    <div className="flex items-baseline justify-between gap-3">
                      <span className="min-w-0 truncate font-medium">{n.name}</span>
                      {n.status?.available && <span className="shrink-0 text-xs tabular-nums text-slate-500 dark:text-muted">{n.status?.current} → {n.status?.latest}</span>}
                    </div>
                    {p.manual && <p className="text-xs text-slate-600 dark:text-muted">{p.manual.label}</p>}
                    {p.manual?.detail?.startsWith(MANUAL_URL_PREFIX) && (
                      <a href={p.manual.detail} target="_blank" rel="noopener noreferrer" className="inline-block text-xs font-medium text-accent-text hover:underline">Descargar para Mac</a>
                    )}
                  </div>
                ))}
                {autoRows.length > 0 && (
                  <ul className="space-y-1 border-t border-slate-200 px-4 py-3 text-xs dark:border-border">
                    {autoRows.map(({ n, p }) => (
                      <li key={`auto-${n.node}`} className="flex items-baseline justify-between gap-3">
                        <span className="min-w-0 truncate font-medium">{n.name}</span>
                        <span className="shrink-0 tabular-nums text-slate-500 dark:text-muted">{p.core ? `${n.status?.current} → ${n.status?.latest}` : p.providers.join(", ")}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
              {autoRows.length > 0 && (
                <div className="shrink-0 space-y-3 border-t border-slate-200 p-4 dark:border-border">
                  {confirming && (
                    <p className="text-slate-600 dark:text-text-secondary">
                      {!hasManual ? "Cada nodo se reiniciará al terminar." : autoHasCore ? "Los nodos que lo necesiten se reiniciarán al terminar." : "Los cambios se aplican al terminar."}
                      {activeTurns > 0 && ` Los nodos con turnos en marcha (${activeTurns}) se saltarán.`}
                    </p>
                  )}
                  <div className="flex justify-end gap-2">
                    {confirming && <Button variant="bare" className="sm:h-8" onClick={() => setConfirming(false)}>Cancelar</Button>}
                    <Button className="sm:h-8" onClick={() => { if (!confirming) { setConfirming(true); return; } close(); run.mutate(); }}>
                      {confirming ? "Actualizar y reiniciar" : hasManual && !autoHasCore ? "Actualizar proveedores" : autoRows.length === 1 ? "Actualizar" : `Actualizar ${autoRows.length} nodos`}
                    </Button>
                  </div>
                </div>
              )}
            </>
          )}
          {(run.error || nodeErrors.length > 0) && (
            <div className="shrink-0 space-y-1 px-4 pb-4">
              <ErrorText error={run.error} />
              {nodeErrors.map((e) => <p key={e.key} className="text-danger-text"><span className="font-medium">{e.name}:</span> {e.message}</p>)}
            </div>
          )}
        </div>,
        button.current?.closest("dialog") ?? document.body,
      )}
    </>
  );
}
