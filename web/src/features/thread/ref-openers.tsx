import { useCallback, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type { ThreadView } from "../../api/client";
import { ArtifactRefContext, FileRefContext, GithubRefsContext, ThreadBrowserContext, type FileRef, type GithubRefs } from "../../components/refs";
import { Button, Modal } from "../../components/ui";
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
  const [outside, setOutside] = useState(false);
  const refs = useProjectRefs(t.project_id);
  const latest = useRef(onOpen);
  useLayoutEffect(() => { latest.current = onOpen; });
  const openFile = useCallback((ref: FileRef) => {
    const p = fileRefPath(ref.path, t.worktree);
    if (!p) {
      setOutside(true);
      return;
    }
    // A line is shown in the editor, also when the file was open as a diff.
    fileBuffers.open(t.id, p, ref.line ? { line: ref.line, end: ref.end, view: "editor" } : undefined);
    showPanelTab(t.id, "files");
    latest.current?.();
  }, [t.id, t.worktree]);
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
        <Modal title="Archivo fuera de la carpeta del hilo" onClose={() => setOutside(false)}>
          <p className="text-sm">El panel Archivos solo puede abrir archivos de la carpeta de este hilo.</p>
          <div className="mt-4 flex justify-end">
            <Button onClick={() => setOutside(false)}>Entendido</Button>
          </div>
        </Modal>
      )}
    </FileRefContext.Provider>
  );
}
