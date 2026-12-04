import { useQueryClient } from "@tanstack/react-query";
import { lazy,Suspense,useEffect,useState,type ReactNode } from "react";
import { api,type Artifact } from "../../api/client";
import { useArtifact } from "../../api/queries/artifacts";
import { useCall,useProjects } from "../../api/queries/hooks";
import { qk } from "../../api/queries/keys";
import { syncLabel,type SyncState } from "../../components/doc-editor";
import { Button,ErrorText } from "../../components/ui";
import { hasWindowClose } from "../../lib/window-close";
import { useTheme } from "../../theme";
import type { WhiteboardTools } from "./whiteboard-canvas";
import { WhiteboardPill } from "./whiteboard-pill";

// useFloatingInset gives the height of the box floating over a full screen
// board ([data-floating-box]), so its bottom controls stay above it.
function useFloatingInset(on: boolean) {
  const [inset, setInset] = useState(0);
  useEffect(() => {
    if (!on) return;
    let box: Element | null = null;
    const observer = new ResizeObserver(() => setInset(box?.getBoundingClientRect().height ?? 0));
    // The box may mount after the board: look for it until it is there.
    const find = () => {
      const next = document.querySelector("[data-floating-box]");
      if (next === box) return;
      if (box) observer.unobserve(box);
      box = next;
      if (box) observer.observe(box);
      setInset(box?.getBoundingClientRect().height ?? 0);
    };
    find();
    const timer = window.setInterval(find, 1000);
    return () => { window.clearInterval(timer); observer.disconnect(); };
  }, [on]);
  return inset;
}

// Excalidraw is heavy: it loads only when a board opens.
const WhiteboardCanvas = lazy(() => import("./whiteboard-canvas"));

type Props = { id: string; lead?: ReactNode; actions?: ReactNode; bottom?: string; top?: boolean; threadId?: string };

// ArtifactWhiteboard shows one whiteboard artifact: its header and the editor.
// lead and actions are what the surrounding view adds to the header; top says
// the header sits at the top of the window, where its buttons go; bottom leaves
// room under the board for what floats over it.
export function ArtifactWhiteboard(props: Props) {
  const artifact = useArtifact(props.id);
  if (artifact.error) return <div className="space-y-2 p-4">{props.lead}<ErrorText error={artifact.error} /></div>;
  return artifact.data ? <Loaded key={props.id} a={artifact.data} {...props} /> : null;
}

// PILL_INSET keeps Excalidraw's bottom controls above the side panel's pill.
const PILL_INSET = 52;

function Loaded({ a, lead, actions, bottom = "", top, threadId }: Props & { a: Artifact }) {
  const qc = useQueryClient();
  const projects = useProjects();
  const [dark] = useTheme();
  const floating = useFloatingInset(!!top);
  const pill = !top && !!threadId && !a.archived_at;
  const inset = pill ? PILL_INSET : floating;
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
  const rename = useCall(async (title: string) => keep(await api.artifacts.rename(a.id, title)));
  const restore = useCall(async () => keep(await api.artifacts.restore(a.id)));
  const project = projects.data?.find((p) => p.id === a.project_id);
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className={`flex shrink-0 flex-wrap items-center gap-2 border-b border-slate-200 px-3 py-1.5 text-xs text-slate-500 dark:border-border dark:text-muted ${top && hasWindowClose ? "sm:pr-28" : ""}`}>
        {lead}
        <input key={a.title} defaultValue={a.title} disabled={archived} aria-label="Título del artefacto" placeholder="Sin título"
          onFocus={(e) => { if (e.currentTarget.value === "Sin título") e.currentTarget.select(); }}
          onBlur={(e) => { const title = e.target.value.trim(); if (title && title !== a.title) rename.mutate(title); else e.target.value = a.title; }}
          onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }}
          className="min-w-32 flex-1 truncate rounded bg-transparent px-1.5 py-0.5 text-sm font-semibold text-slate-900 outline-none transition-colors hover:bg-slate-100 focus:bg-slate-100 focus:ring-1 focus:ring-slate-300 dark:text-text dark:hover:bg-raised dark:focus:bg-raised dark:focus:ring-border-strong" />
        <span>{project?.name ?? (a.project_id ? "Proyecto" : "General")}</span>
        <span aria-live="polite">{syncLabel(state)}</span>
        <span className="tabular-nums">v{a.revision}</span>
        {actions}
      </div>
      {archived && (
        <p className="m-3 mb-0 flex items-center gap-3 rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:bg-amber-950/40 dark:text-amber-300">
          En la papelera.<Button className="text-xs" onClick={() => restore.mutate()} disabled={restore.isPending}>Restaurar</Button>
        </p>
      )}
      <ErrorText error={error ?? rename.error ?? restore.error} />
      <div className={`flex min-h-0 flex-1 flex-col ${bottom}`}><div className={`relative min-h-0 flex-1 ${top || pill ? "wb-inset" : ""}`}
        style={top || pill ? { ["--wb-inset" as string]: `${Math.ceil(inset)}px` } : undefined} data-artifact-id={a.id} data-artifact-title={a.title}>
        <Suspense fallback={<p className="p-4 text-sm text-slate-500 dark:text-muted">Cargando pizarra…</p>}>
          <WhiteboardCanvas a={a} dark={dark} readOnly={archived} onState={setState} onError={setError}
            onSaved={(next) => { setError(null); keep(next); }} onTools={setTools} onSelection={setSelection} />
        </Suspense>
        {pill && threadId && <WhiteboardPill a={a} threadId={threadId} tools={tools} selection={selection} />}
      </div></div>
    </div>
  );
}
