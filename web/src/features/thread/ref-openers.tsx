import { useCallback, useLayoutEffect, useRef, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { qk } from "../../api/queries/keys";
import { useOpenPdf } from "../artifacts/use-open-pdf";
import { openDocument } from "./reference-document";
import { readReference } from "./read-reference";
import type { ThreadView } from "../../api/client";
import { ArtifactRefContext, FileRefContext, GithubRefsContext, ThreadBrowserContext, type FileRef, type GithubRefs } from "../../components/refs";
import { events } from "../../lib/store";
import { fileBuffers } from "../../lib/files/buffers";
import { useProjectRefs } from "../github/project-refs";
import { openInThreadBrowser } from "./browser-panel";
import { fileRefPath } from "./file-ref-path";
import { showPanelTab } from "./side-panel";

const noRefs: GithubRefs = { open: new Map() };

// RefOpeners makes the references inside it, in messages or in the composer,
// open in the side panel of the thread (or panelThreadId when shown inside
// another thread's panel). onOpen runs after, for a view that does not show
// that panel. The openers are stable: the composer does not rerender with each
// token of the answer.
export function RefOpeners({ thread: t, panelThreadId, onOpen, children }: { thread: ThreadView; panelThreadId?: string; onOpen?: () => void; children: ReactNode }) {
  const qc = useQueryClient();
  const refs = useProjectRefs(t.project_id);
  const latest = useRef(onOpen);
  useLayoutEffect(() => { latest.current = onOpen; });
  const panelId = panelThreadId ?? t.id;
  const openPdf = useOpenPdf(panelId, t.project_id ?? null);
  const openFile = useCallback((ref: FileRef) => {
    const p = fileRefPath(ref.path, t.worktree);
    const sourceThread = t.id !== panelId ? t.id : undefined;
    if (/\.pdf$/i.test(ref.path)) {
      const path = p ?? ref.path;
      void openPdf(JSON.stringify([t.id, path]), path.split("/").pop() ?? "", () => readReference(t.id, path)).then((id) => {
        if (id) latest.current?.();
      });
      return;
    }
    if (/\.html?$/i.test(ref.path)) {
      void openDocument(panelId, t.project_id ?? null, p ?? ref.path, undefined, sourceThread).then(() => {
        void qc.invalidateQueries({ queryKey: qk.artifacts() });
        latest.current?.();
      }).catch(() => {
        events.referenceOpened.emit({ thread: panelId, path: p ?? ref.path, sourceThread });
      });
      return;
    }
    if (!p || (!ref.line && /\.(md|markdown)$/i.test(p))) {
      events.referenceOpened.emit({ thread: panelId, path: p ?? ref.path, sourceThread });
      latest.current?.();
      return;
    }
    // A line is shown in the editor, also when the file was open as a diff.
    fileBuffers.open(panelId, p, ref.line ? { line: ref.line, end: ref.end, view: "editor" } : undefined);
    showPanelTab(panelId, "files");
    latest.current?.();
  }, [openPdf, panelId, qc, t.id, t.project_id, t.worktree]);
  const openArtifact = useCallback((id: string) => {
    showPanelTab(panelId, "artifacts", { artifact: id, full: false });
    latest.current?.();
  }, [panelId]);
  const openPage = useCallback((url: string) => {
    void openInThreadBrowser(panelId, url);
    latest.current?.();
  }, [panelId]);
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
