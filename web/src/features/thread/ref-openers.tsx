import { useCallback, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type { ThreadView } from "../../api/client";
import { ArtifactRefContext, FileRefContext, GithubRefsContext, ThreadBrowserContext, type FileRef, type GithubRefs } from "../../components/refs";
import { Button, Modal } from "../../components/ui";
import { events } from "../../lib/store";
import { fileBuffers } from "../../lib/files/buffers";
import { useProjectRefs } from "../github/project-refs";
import { openInThreadBrowser } from "./browser-panel";
import { fileRefPath } from "./file-ref-path";
import { showPanelTab } from "./side-panel";

const noRefs: GithubRefs = { open: new Map() };

// RefOpeners makes the references inside it, in messages or in the composer,
// open in the side panel of the thread. onOpen runs after, for a view that does
// not show that panel. The openers are stable: the composer does not rerender
// with each token of the answer.
export function RefOpeners({ thread: t, onOpen, children }: { thread: ThreadView; onOpen?: () => void; children: ReactNode }) {
  const [outside, setOutside] = useState<string>();
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const request = useRef<AbortController | null>(null);
  useLayoutEffect(() => () => request.current?.abort(), [t.id]);
  const dismiss = () => {
    request.current?.abort();
    request.current = null;
    setLoading(false);
    setOutside(undefined);
    setError("");
  };
  const refs = useProjectRefs(t.project_id);
  const latest = useRef(onOpen);
  useLayoutEffect(() => { latest.current = onOpen; });
  const openFile = useCallback((ref: FileRef) => {
    const p = fileRefPath(ref.path, t.worktree);
    if (!p) {
      if (!/^(?:[a-z]:)?\/[^/]/i.test(ref.path) || ref.path.split("/").includes("..")) {
        setError("Usa una ruta absoluta del nodo para abrir un archivo externo.");
      }
      setOutside(ref.path);
      return;
    }
    // A line is shown in the editor, also when the file was open as a diff.
    fileBuffers.open(t.id, p, ref.line ? { line: ref.line, end: ref.end, view: "editor" } : undefined);
    showPanelTab(t.id, "files");
    latest.current?.();
  }, [t.id, t.worktree]);
  const preview = async (path: string) => {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setLoading(true);
    try {
      const response = await fetch(`/api/threads/${encodeURIComponent(t.id)}/reference-preview`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path }), signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      if (!response.ok) {
        const messages: Record<number, string> = {
          400: "La ruta o el formato no admite vista previa en este nodo.",
          403: "El nodo no permite leer este archivo o no reconoce la referencia en el hilo.",
          404: "El archivo ya no existe en el nodo del hilo.",
          413: "El archivo supera el límite de vista previa (2 MiB de texto o 32 MiB de imágenes y PDF).",
        };
        setError(messages[response.status] ?? "No se pudo consultar el archivo en el nodo del hilo.");
        return;
      }
      const blob = await response.blob();
      if (controller.signal.aborted) return;
      events.referenceOpened.emit({ thread: t.id, path, blob });
      dismiss();
      latest.current?.();
    } catch {
      if (!controller.signal.aborted) setError("No se pudo conectar con el nodo del hilo.");
    }
  };
  const openArtifact = useCallback((id: string) => {
    showPanelTab(t.id, "artifacts", { artifact: id, full: false });
    latest.current?.();
  }, [t.id]);
  const openPage = useCallback((url: string) => {
    void openInThreadBrowser(t.id, url);
    latest.current?.();
  }, [t.id]);
  return (
    <FileRefContext.Provider value={openFile}>
      <ArtifactRefContext.Provider value={openArtifact}>
        <GithubRefsContext.Provider value={refs ?? noRefs}>
          <ThreadBrowserContext.Provider value={openPage}>{children}</ThreadBrowserContext.Provider>
        </GithubRefsContext.Provider>
      </ArtifactRefContext.Provider>
      {outside && (
        <Modal title={error ? "Vista previa no disponible" : "¿Abrir archivo externo?"} onClose={dismiss}>
          <p className="break-all font-mono text-sm" dir="ltr">{outside}</p>
          <p className="text-sm">{error || "Dory leerá este archivo del nodo del hilo y lo mostrará en modo de solo lectura."}</p>
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={dismiss}>{error ? "Cerrar" : "Cancelar"}</Button>
            {!error && <Button disabled={loading} onClick={() => void preview(outside)}>{loading ? "Abriendo…" : "Abrir"}</Button>}
          </div>
        </Modal>
      )}
    </FileRefContext.Provider>
  );
}
