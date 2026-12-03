import { useQueryClient } from "@tanstack/react-query";
import { EditorContent } from "@tiptap/react";
import { useEffect,type ReactNode } from "react";
import { api,type Artifact } from "../../api/client";
import { useArtifact } from "../../api/queries/artifacts";
import { useCall,useProjects } from "../../api/queries/hooks";
import { qk } from "../../api/queries/keys";
import { FollowButton,syncLabel,useDocEditor,useFollowing } from "../../components/doc-editor";
import { Button,ErrorText,prose } from "../../components/ui";
import { hasWindowClose } from "../../lib/window-close";

type Props = { id: string; lead?: ReactNode; actions?: ReactNode; bottom?: string; top?: boolean };

// ArtifactDoc shows one artifact with its title, project and editor. lead and
// actions are what the surrounding view adds to the header; bottom leaves room
// under the text for what floats over it; top says the header sits at the top of
// the window, where its buttons go.
export function ArtifactDoc(props: Props) {
  const artifact = useArtifact(props.id);
  if (artifact.error) return <div className="space-y-2 p-4">{props.lead}<ErrorText error={artifact.error} /></div>;
  return artifact.data ? <Loaded key={props.id} a={artifact.data} {...props} /> : null;
}

function Loaded({ a, lead, actions, bottom = "", top }: Props & { a: Artifact }) {
  const qc = useQueryClient();
  const projects = useProjects();
  const [following, setFollow] = useFollowing();
  const archived = !!a.archived_at;
  const keep = (next: Artifact) => { qc.setQueryData(qk.artifact(next.id), next); void qc.invalidateQueries({ queryKey: qk.artifacts() }); return next; };
  // Saving waits for a longer pause than the plan: each save travels whole to every node.
  const doc = useDocEditor(a, following, {
    delay: 1500,
    save: async (body, revision) => keep(await api.artifacts.save(a.id, body, revision)),
    fetch: () => qc.fetchQuery({ queryKey: qk.artifact(a.id), queryFn: () => api.artifacts.get(a.id), staleTime: 0 }),
  });
  useEffect(() => { doc.editor?.setEditable(!archived, false); }, [doc.editor, archived]);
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
        <span aria-live="polite">{syncLabel(doc.state)}</span>
        <FollowButton following={following} onChange={setFollow} />
        {actions}
      </div>
      {archived && (
        <p className="m-3 mb-0 flex items-center gap-3 rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:bg-amber-950/40 dark:text-amber-300">
          En la papelera.<Button className="text-xs" onClick={() => restore.mutate()} disabled={restore.isPending}>Restaurar</Button>
        </p>
      )}
      {doc.notice && (
        <p className="m-3 mb-0 flex flex-wrap items-center gap-2 rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:bg-amber-950/40 dark:text-amber-300">
          {doc.notice}<button type="button" className="underline" onClick={doc.dismiss}>Entendido</button>
        </p>
      )}
      <div data-scroller className={`min-h-0 flex-1 overflow-y-auto ${bottom}`}>
        <div className="relative mx-auto w-full max-w-[55.2rem]">
          {doc.empty && <p className="pointer-events-none absolute left-5 top-4 text-sm text-slate-400 dark:text-muted">Documento vacío. Escribe o pide al agente que lo escriba.</p>}
          <EditorContent editor={doc.editor} data-doc-editor data-panel-focus className={`${prose} plan-editor px-5 py-4`} />
        </div>
        <div className="px-5 pb-3"><ErrorText error={doc.error ?? rename.error ?? restore.error} /></div>
      </div>
    </div>
  );
}
