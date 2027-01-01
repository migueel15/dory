import { useCallback } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { api, type Attachment, type ThreadView } from "../../api/client";
import type { ArtifactSummary } from "../../api/types.gen";
import { qk } from "../../api/queries/keys";
import { uuid } from "../../components/ui";
import { events } from "../../lib/store";
import { showPanelTab } from "../thread/side-panel";
import { uploadPdfArtifact } from "./pdf-utils";

export const isPdf = (file: { name: string; type?: string; mime?: string }) =>
  (file.type ?? file.mime) === "application/pdf" || /\.pdf$/i.test(file.name);

const opening = new Set<string>();
// The artifact each attachment was opened as: its content never changes, so
// opening it again does not upload it again.
const opened = new Map<string, string>();

// useOpenPdf opens a PDF in the viewer of the thread's side panel. The viewer
// shows artifacts, so the file becomes one, reused when the content is the same.
// Resolves to nothing when it fails: the banner over the message box says why.
export function useOpenPdf(threadId: string, projectId?: string | null) {
  const qc = useQueryClient();
  return useCallback(async (key: string, name: string, read: () => Promise<Blob>, immutable = false): Promise<string | undefined> => {
    const id = JSON.stringify([threadId, key]);
    const known = immutable ? opened.get(id) : undefined;
    if (known && qc.getQueryData<ArtifactSummary[]>(qk.artifacts("thread", threadId))?.some((a) => a.id === known)) {
      showPanelTab(threadId, "artifacts", { artifact: known, full: false, page: 1, visiblePages: [1] });
      return known;
    }
    if (opening.has(id)) return;
    opening.add(id);
    // A stored attachment has the id of its message before the name.
    const fileName = name.replace(/^run-[a-z0-9]{12}-\d{1,6}-/, "") || "documento.pdf";
    try {
      let blob: Blob;
      try {
        blob = await read();
      } catch (error) {
        events.pdfUpload.emit({ id: uuid(), threadId, fileName, phase: "error", error: error instanceof Error ? error.message : "PDF no disponible." });
        return;
      }
      const project = projectId === undefined ? qc.getQueryData<ThreadView>(qk.thread(threadId))?.project_id : projectId;
      const artifact = await uploadPdfArtifact({ file: new File([blob], fileName, { type: "application/pdf" }), threadId, projectId: project ?? null })
        .catch(() => undefined); // Reported through pdfUpload.
      if (!artifact) return;
      if (immutable) opened.set(id, artifact);
      void qc.invalidateQueries({ queryKey: qk.artifacts() });
      return artifact;
    } finally {
      opening.delete(id);
    }
  }, [qc, threadId, projectId]);
}

// useOpenPdfAttachment opens a file of a message, sent or still in the box.
export function useOpenPdfAttachment(threadId: string) {
  const open = useOpenPdf(threadId);
  return useCallback((file: Pick<Attachment, "id" | "name">, local?: File) => void open(file.id, file.name, async () => {
    if (local) return local;
    const res = await fetch(api.attachmentUrl(threadId, file.id), { credentials: "include" }).catch(() => { throw new Error("Nodo no disponible."); });
    if (!res.ok) throw new Error("No se pudo abrir el archivo.");
    return res.blob();
  }, true), [open, threadId]);
}
