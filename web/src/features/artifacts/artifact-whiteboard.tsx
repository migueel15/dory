import { useQueryClient } from "@tanstack/react-query";
import { lazy,Suspense,useState } from "react";
import type { Artifact } from "../../api/client";
import { qk } from "../../api/queries/keys";
import { syncLabel,type SyncState } from "../../components/doc-editor";
import { ErrorText } from "../../components/ui";
import { useTheme } from "../../theme";
import { ArtifactHeader,type ArtifactViewProps } from "./artifact-header";
import type { WhiteboardTools } from "./whiteboard-canvas";
import { BoardMarks } from "./artifact-marks";
import { WhiteboardFullComment,WhiteboardPill } from "./whiteboard-pill";

// Excalidraw is heavy: it loads only when a board opens.
const WhiteboardCanvas = lazy(() => import("./whiteboard-canvas"));

// ArtifactWhiteboard shows one whiteboard artifact: its header and the editor.
export function ArtifactWhiteboard({ a, lead, actions, titled, more, top, boxed, threadId }: ArtifactViewProps & { a: Artifact }) {
  const qc = useQueryClient();
  const [dark] = useTheme();
  const pill = !boxed && !!threadId && !a.archived_at;
  const [tools, setTools] = useState<WhiteboardTools | null>(null);
  const [selection, setSelection] = useState<string[]>([]);
  const [state, setState] = useState<SyncState>("saved");
  const [error, setError] = useState<unknown>(null);
  const archived = !!a.archived_at;
  const keep = (next: Artifact) => {
    qc.setQueryData(qk.artifact(next.id), next);
    void qc.invalidateQueries({ queryKey: qk.artifacts() });
    return next;
  };
  return (
    <div className="flex h-full min-h-0 flex-col">
      <ArtifactHeader a={a} lead={lead} actions={actions} titled={titled} more={more} top={top} state={syncLabel(state)}
        tools={<span className="px-1.5 text-xs tabular-nums">v{a.revision}</span>} />
      <ErrorText error={error} />
      <div className={`relative min-h-0 flex-1 ${boxed && !archived ? "board-under-box" : ""}`} data-artifact-id={a.id} data-artifact-title={a.title}>
        <Suspense fallback={<p className="p-4 text-sm text-slate-500 dark:text-muted">Cargando pizarra…</p>}>
          <WhiteboardCanvas a={a} dark={dark} readOnly={archived} onState={setState} onError={setError}
            onSaved={(next) => { setError(null); keep(next); }} onTools={setTools} onSelection={setSelection} />
        </Suspense>
        {!archived && <BoardMarks artifact={a.id} tools={tools} />}
        {pill && <WhiteboardPill a={a} tools={tools} selection={selection} />}
        {boxed && !a.archived_at && <WhiteboardFullComment a={a} tools={tools} selection={selection} />}
      </div>
    </div>
  );
}
