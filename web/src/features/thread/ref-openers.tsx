import { useCallback, useLayoutEffect, useRef, type ReactNode } from "react";
import type { ThreadView } from "../../api/client";
import { ArtifactRefContext, FileRefContext, GithubRefsContext, ThreadBrowserContext, type FileRef, type GithubRefs } from "../../components/refs";
import { fileBuffers } from "../../lib/files/buffers";
import { useProjectRefs } from "../github/project-refs";
import { openInThreadBrowser } from "./browser-panel";
import { showPanelTab } from "./side-panel";

const noRefs: GithubRefs = { open: new Map() };

// RefOpeners makes the references inside it, in messages or in the composer,
// open in the side panel of the thread. onOpen runs after, for a view that does
// not show that panel. The openers are stable: the composer does not rerender
// with each token of the answer.
export function RefOpeners({ thread: t, onOpen, children }: { thread: ThreadView; onOpen?: () => void; children: ReactNode }) {
  const refs = useProjectRefs(t.project_id);
  const latest = useRef(onOpen);
  useLayoutEffect(() => { latest.current = onOpen; });
  const openFile = useCallback((ref: FileRef) => {
    const folder = (t.worktree ?? "").replace(/\\/g, "/").replace(/\/+$/, "");
    let p = ref.path.replace(/\\/g, "/");
    if (folder && p.startsWith(`${folder}/`)) p = p.slice(folder.length + 1);
    p = p.replace(/^\.\//, "").replace(/^\/+/, "");
    if (!p) return;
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
    </FileRefContext.Provider>
  );
}
