import { CheckCircle, CircleNotch, FilePdf, WarningCircle, X } from "@phosphor-icons/react";
import { useState } from "react";
import { useArtifact } from "../../api/queries/artifacts";
import { events, useEmitter, type PdfUploadStatus } from "../../lib/store";
import { showPanelTab, useSidePanel } from "../thread/side-panel";
import { formatVisibleRange } from "./pdf-utils";

export type ActivePdfContext = {
  id: string;
  title: string;
  page: number;
  visiblePages?: number[];
};

export function useActivePdfContext(threadId: string): ActivePdfContext | null {
  const panel = useSidePanel(threadId);
  const meta = panel.meta.artifacts;
  const isOpen = (panel.open && panel.active === "artifacts") || !!meta?.full;
  const artifactId = isOpen ? meta?.artifact : undefined;
  const artifact = useArtifact(artifactId ?? "");
  if (!artifactId || artifact.data?.kind !== "pdf") return null;
  return {
    id: artifactId,
    title: artifact.data.title,
    page: meta?.page ?? 1,
    visiblePages: meta?.visiblePages,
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
    <span className="inline-flex items-center gap-1.5 rounded-full border border-blue-200 bg-blue-50 px-2.5 py-0.5 text-xs font-medium text-blue-800 dark:border-blue-900/60 dark:bg-blue-950/40 dark:text-blue-200">
      <FilePdf className="size-3.5 shrink-0 text-red-500" />
      <span>p. {ctx.page}{range}</span>
      <button
        type="button"
        onClick={onDismiss}
        title="Quitar contexto de página"
        aria-label="Quitar contexto de página"
        className="ml-0.5 rounded-full p-0.5 hover:bg-blue-200/60 dark:hover:bg-blue-900/60"
      >
        <X className="size-3" />
      </button>
    </span>
  );
}

export function PdfUploadBanner({ threadId }: { threadId: string }) {
  const [uploads, setUploads] = useState<PdfUploadStatus[]>([]);
  useEmitter(events.pdfUpload, (status) => {
    if (status.threadId !== threadId) return;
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
    <div className="mx-3 mb-2 space-y-1.5 sm:mx-6">
      {uploads.map((u) => (
        <div
          key={u.id}
          className="flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs shadow-xs dark:border-border dark:bg-surface"
        >
          {u.phase === "uploading" || u.phase === "extracting" ? (
            <CircleNotch className="size-4 shrink-0 animate-spin text-blue-500" />
          ) : u.phase === "done" ? (
            <CheckCircle className="size-4 shrink-0 text-emerald-500" />
          ) : (
            <WarningCircle className="size-4 shrink-0 text-red-500" />
          )}
          <FilePdf className="size-4 shrink-0 text-red-500" />
          <div className="min-w-0 flex-1">
            <div className="truncate font-medium text-slate-800 dark:text-text-primary">{u.fileName}</div>
            <div className="text-[11px] text-slate-500 dark:text-muted">
              {u.phase === "uploading" && "Subiendo PDF…"}
              {u.phase === "extracting" && (u.pages ? `Extrayendo texto (${u.extractedPages ?? 0} / ${u.pages} págs.)…` : "Extrayendo texto…")}
              {u.phase === "done" && `${u.pages ?? 0} páginas · texto extraído`}
              {u.phase === "error" && (u.error || "Error al procesar el PDF")}
            </div>
          </div>
          {u.phase === "done" && u.artifactId && (
            <button
              type="button"
              onClick={() => showPanelTab(threadId, "artifacts", { artifact: u.artifactId, full: false, page: 1 })}
              className="shrink-0 rounded-md px-2 py-1 text-xs font-medium text-blue-600 hover:bg-blue-50 dark:text-blue-400 dark:hover:bg-blue-950/40"
            >
              Abrir
            </button>
          )}
          <button
            type="button"
            onClick={() => setUploads((prev) => prev.filter((x) => x.id !== u.id))}
            aria-label="Cerrar"
            className="shrink-0 rounded p-0.5 text-slate-400 hover:text-slate-700 dark:hover:text-text-primary"
          >
            <X className="size-3.5" />
          </button>
        </div>
      ))}
    </div>
  );
}
