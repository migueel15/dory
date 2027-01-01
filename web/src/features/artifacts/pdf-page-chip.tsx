import { ChatCircle, CircleNotch, FilePdf, Sparkle, WarningCircle, X } from "@phosphor-icons/react";
import { useAnchor } from "../../lib/anchor";
import { Icon } from "../../components/icon";
import { useEffect, useState, useRef } from "react";
import { useArtifact } from "../../api/queries/artifacts";
import { iconButton, popupRow } from "../../components/ui";
import { events, openBoards, useEmitter, type PdfUploadStatus } from "../../lib/store";
import { useSidePanel } from "../thread/side-panel";
import { formatVisibleRange } from "./pdf-utils";

export type ActivePdfContext = {
  id: string;
  title: string;
  page: number;
  visiblePages?: number[];
  zoneMode?: boolean;
};

export function useActivePdfContext(threadId: string): ActivePdfContext | null {
  const panel = useSidePanel(threadId);
  const meta = panel.meta.artifacts;
  const isOpen = (panel.open && panel.active === "artifacts") || !!meta?.full;
  const artifactId = isOpen ? meta?.artifact : undefined;
  const artifact = useArtifact(artifactId ?? "");
  const [live, setLive] = useState<{ artifact: string; page: number; visiblePages: number[]; zoneMode: boolean } | null>(null);
  useEmitter(events.pdfState, (st) => {
    if (st.artifact === artifactId) setLive(st);
  });
  if (!artifactId || artifact.data?.kind !== "pdf") return null;
  const matching = live?.artifact === artifactId ? live : null;
  return {
    id: artifactId,
    title: artifact.data.title,
    page: matching?.page ?? meta?.page ?? 1,
    visiblePages: matching?.visiblePages ?? meta?.visiblePages,
    zoneMode: matching?.zoneMode ?? false,
  };
}

export function PdfPageChip({
  ctx,
  onDismiss,
}: {
  ctx: ActivePdfContext;
  onDismiss: () => void;
}) {
  const range = ctx.visiblePages && ctx.visiblePages.length > 1
    ? ` · visibles ${formatVisibleRange(ctx.visiblePages)}`
    : "";
  return (
    <span className="inline-flex items-center gap-1.5 rounded-full border border-accent-border bg-accent-subtle px-2.5 py-0.5 text-xs font-medium text-accent-text">
      <Icon icon={FilePdf} className="size-3.5 shrink-0 text-artifact-pdf" />
      <span>p. {ctx.page}{range}</span>
      <button
        type="button"
        onClick={onDismiss}
        title="Quitar contexto de página"
        aria-label="Quitar contexto de página"
        className="ml-0.5 rounded-full p-0.5 hover:bg-accent-mark/15"
      >
        <Icon icon={X} className="size-3" />
      </button>
    </span>
  );
}

export function PdfComposerActions({ activePdf }: { activePdf: ActivePdfContext }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  useAnchor({ open, trigger: box, panel, at: "top-left" });
  const fire = (action: "zone" | "explain" | "summarize-page" | "summarize-doc") => {
    setOpen(false);
    events.pdfAction.emit({ artifact: activePdf.id, action });
  };
  return (
    <div ref={box} className="flex items-center gap-0.5">
      <button
        type="button"
        onClick={() => fire("zone")}
        title={activePdf.zoneMode ? "Salir de comentar zona" : "Comentar una zona del PDF"}
        aria-label={activePdf.zoneMode ? "Salir de comentar zona" : "Comentar una zona del PDF"}
        aria-pressed={!!activePdf.zoneMode}
        className={`${iconButton} ${activePdf.zoneMode ? "!bg-accent-subtle !text-accent-text" : ""}`}
      >
        <Icon icon={ChatCircle} weight={activePdf.zoneMode ? "fill" : "regular"} className="size-4" />
      </button>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        title={`Acciones rápidas del PDF (p. ${activePdf.page})`}
        aria-label="Acciones rápidas del PDF"
        className={iconButton}
      >
        <Icon icon={Sparkle} className="size-4 text-info" />
      </button>
      {open && (
        <div ref={panel} className="popup fixed z-30 w-52 p-1">
          <button type="button" onClick={() => fire("explain")} className={popupRow}>
            Explicar página {activePdf.page}
          </button>
          <button type="button" onClick={() => fire("summarize-page")} className={popupRow}>
            Resumir página {activePdf.page}
          </button>
          <button type="button" onClick={() => fire("summarize-doc")} className={popupRow}>
            Resumir documento
          </button>
        </div>
      )}
    </div>
  );
}

export function PdfUploadBanner({ threadId }: { threadId: string }) {
  const [uploads, setUploads] = useState<PdfUploadStatus[]>([]);
  useEmitter(events.pdfUpload, (status) => {
    if (status.threadId !== threadId) return;
    if (status.phase === "done") {
      // Side panel opens automatically when ready; drop the progress bar.
      setUploads((prev) => prev.filter((u) => u.id !== status.id));
      return;
    }
    setUploads((prev) => {
      const idx = prev.findIndex((u) => u.id === status.id);
      if (idx === -1) return [...prev, status];
      const next = [...prev];
      next[idx] = status;
      return next;
    });
  });

  if (uploads.length === 0) return null;

  return (
    <div className="mb-2 space-y-1.5">
      {uploads.map((u) => (
        <div
          key={u.id}
          className="flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs shadow-xs dark:border-border dark:bg-surface"
        >
          {u.phase === "uploading" || u.phase === "extracting" ? (
            <Icon icon={CircleNotch} className="size-4 shrink-0 animate-spin text-info" />
          ) : (
            <Icon icon={WarningCircle} className="size-4 shrink-0 text-danger-text" />
          )}
          <Icon icon={FilePdf} className="size-4 shrink-0 text-artifact-pdf" />
          <div className="min-w-0 flex-1">
            <div className="truncate font-medium text-slate-900 dark:text-text">{u.fileName}</div>
            <div className="text-[11px] text-slate-500 dark:text-muted">
              {u.phase === "uploading" && "Subiendo PDF…"}
              {u.phase === "extracting" && (u.pages ? `Extrayendo texto (${u.extractedPages ?? 0} / ${u.pages} págs.)…` : "Extrayendo texto…")}
              {u.phase === "error" && (u.error || "Error al procesar el PDF")}
            </div>
          </div>
          <button
            type="button"
            onClick={() => setUploads((prev) => prev.filter((x) => x.id !== u.id))}
            aria-label="Cerrar"
            className="shrink-0 rounded p-0.5 text-slate-400 dark:text-muted hover:text-slate-700 dark:hover:text-white"
          >
            <Icon icon={X} className="size-3.5" />
          </button>
        </div>
      ))}
    </div>
  );
}

// useActiveBoard is the full screen board of a thread, if one is open, and
// whether it is in comment mode.
export function useActiveBoard(threadId: string): { artifact: string; picking: boolean } | null {
  const [board, setBoard] = useState(() => openBoards.get(threadId) ?? null);
  useEmitter(events.whiteboardState, (st) => {
    if (st.thread === threadId) setBoard(st.open ? { artifact: st.artifact, picking: st.picking } : null);
  });
  // A board that mounts with the box (going full screen from the panel) says
  // so before the box listens: read it again once listening.
  useEffect(() => setBoard(openBoards.get(threadId) ?? null), [threadId]);
  return board;
}

// WhiteboardComposerActions is the comment button of the thread's box over a
// full screen board: it turns the board's comment mode on and off.
export function WhiteboardComposerActions({ board }: { board: { artifact: string; picking: boolean } }) {
  return (
    <button
      type="button"
      onClick={() => events.whiteboardAction.emit({ artifact: board.artifact, action: "comment" })}
      title={board.picking ? "Dejar de comentar" : "Comentar: después arrastra o pulsa sobre lo que quieres comentar"}
      aria-label={board.picking ? "Dejar de comentar" : "Comentar elementos de la pizarra"}
      aria-pressed={board.picking}
      className={`${iconButton} ${board.picking ? "!bg-accent-subtle !text-accent-text" : ""}`}
    >
      <Icon icon={ChatCircle} weight={board.picking ? "fill" : "regular"} className="size-4" />
    </button>
  );
}
