import { ArrowLeft,ArrowsIn,ArrowsOut,ChatCircleDots,FileText,LinkBreak,Plus } from "@phosphor-icons/react";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { api,type ArtifactSummary } from "../../api/client";
import { useArtifacts,useThreadArtifacts } from "../../api/queries/artifacts";
import { useCall } from "../../api/queries/hooks";
import { qk } from "../../api/queries/keys";
import { Button,ErrorText,Input,iconButton } from "../../components/ui";
import type { SidePanelState } from "../thread/side-panel";
import { ArtifactDoc } from "./artifact-doc";
import { FloatingComposer } from "./floating-composer";

const TAB = "artifacts";

// NewThreadWithArtifact starts over with a clean context on the same artifact.
function NewThreadWithArtifact({ id }: { id: string }) {
  const navigate = useNavigate();
  return (
    <button type="button" className={iconButton} title="Nuevo hilo con este artefacto" aria-label="Nuevo hilo con este artefacto"
      onClick={() => navigate({ to: "/artifacts/$id", params: { id }, search: { new: true } })}><ChatCircleDots className="size-4" /></button>
  );
}

// ArtifactsPanel is the tab of a thread: its linked artifacts, or the one open.
export function ArtifactsPanel({ threadId, projectId, panel }: { threadId: string; projectId: string | null; panel: SidePanelState }) {
  const qc = useQueryClient();
  const linked = useThreadArtifacts(threadId);
  const [adding, setAdding] = useState(false);
  const selected = panel.meta[TAB]?.artifact;
  const open = (artifact?: string) => panel.setMeta(TAB, { artifact, full: false });
  const refresh = () => qc.invalidateQueries({ queryKey: qk.artifacts() });
  const unlink = useCall((id: string) => api.artifacts.unlink(threadId, id), { onSuccess: () => { open(); return refresh(); } });
  if (selected) {
    return <ArtifactDoc id={selected}
      lead={<button type="button" className={iconButton} title="Artefactos del hilo" aria-label="Artefactos del hilo" onClick={() => open()}><ArrowLeft weight="regular" className="size-4" /></button>}
      actions={<>
        <button type="button" className={iconButton} title="Pantalla completa" aria-label="Pantalla completa" onClick={() => panel.setMeta(TAB, { full: true })}><ArrowsOut className="size-4" /></button>
        <NewThreadWithArtifact id={selected} />
        {linked.data?.some((a) => a.id === selected) && <button type="button" className={iconButton} title="Desvincular del hilo" aria-label="Desvincular del hilo" onClick={() => unlink.mutate(selected)}><LinkBreak className="size-4" /></button>}
        <ErrorText error={unlink.error} />
      </>} />;
  }
  return (
    <div className="space-y-3 p-3">
      <div className="flex items-center justify-between">
        <h2 className="text-sm font-semibold">{adding ? "Añadir un artefacto" : "Artefactos del hilo"}</h2>
        <Button variant="ghost" className="text-xs" onClick={() => setAdding(!adding)}>{adding ? "Cancelar" : <><Plus weight="regular" className="size-3.5" />Añadir</>}</Button>
      </div>
      {adding ? <AddArtifact threadId={threadId} projectId={projectId} linked={linked.data ?? []} onAdded={(id) => { setAdding(false); open(id); void refresh(); }} />
        : <>
          <ErrorText error={linked.error} />
          {linked.data?.length === 0 && <p className="text-sm text-slate-500 dark:text-muted">Ningún artefacto vinculado. Añade uno o pide al agente que lo cree.</p>}
          <ul className="space-y-1">{linked.data?.map((a) => <li key={a.id}><Row a={a} onClick={() => open(a.id)} /></li>)}</ul>
        </>}
    </div>
  );
}

function Row({ a, onClick, disabled }: { a: ArtifactSummary; onClick: () => void; disabled?: boolean }) {
  return (
    <button type="button" onClick={onClick} disabled={disabled} className="flex w-full items-center gap-2 rounded-md px-2 py-2 text-left text-sm hover:bg-slate-100 disabled:opacity-50 dark:hover:bg-raised">
      <FileText className="size-4 shrink-0" /><span className="min-w-0 flex-1 truncate">{a.title}</span>
      <span className="shrink-0 text-xs text-slate-500 dark:text-muted">{a.project_id ? "Proyecto" : "General"}</span>
    </button>
  );
}

// AddArtifact searches the artifacts of the project and the general ones, or
// creates a document in the thread's project.
function AddArtifact({ threadId, projectId, linked, onAdded }: { threadId: string; projectId: string | null; linked: ArtifactSummary[]; onAdded: (id: string) => void }) {
  const [text, setText] = useState("");
  const found = useArtifacts({ q: text.trim() });
  const options = (found.data ?? []).filter((a) => (!a.project_id || !projectId || a.project_id === projectId) && !linked.some((l) => l.id === a.id));
  const link = useCall(async (id: string) => { await api.artifacts.link(threadId, id); return id; }, { onSuccess: onAdded });
  const create = useCall(async () => (await api.artifacts.create({ title: text.trim() || "Documento sin título", project_id: projectId, thread_id: threadId })).id, { onSuccess: onAdded });
  const busy = link.isPending || create.isPending;
  return (
    <div className="space-y-2">
      <Input autoFocus value={text} onChange={(e) => setText(e.target.value)} placeholder="Buscar o titular uno nuevo…" aria-label="Buscar artefactos" />
      <Button onClick={() => create.mutate()} disabled={busy}><Plus weight="regular" className="size-4" />Crear documento{text.trim() && ` «${text.trim()}»`}</Button>
      <ErrorText error={found.error ?? link.error ?? create.error} />
      <ul className="space-y-1">{options.map((a) => <li key={a.id}><Row a={a} onClick={() => link.mutate(a.id)} disabled={busy} /></li>)}</ul>
    </div>
  );
}

// ArtifactFullscreen takes the place of the chat and the panel; the box of the
// thread floats over the artifact.
export function ArtifactFullscreen({ threadId, id, onExit }: { threadId: string; id: string; onExit: () => void }) {
  return (
    <div className="absolute inset-0 z-[35] flex flex-col bg-slate-50 dark:bg-canvas">
      <ArtifactDoc id={id} top bottom="pb-52" actions={<>
        <NewThreadWithArtifact id={id} />
        <button type="button" className={iconButton} title="Volver a la vista normal" aria-label="Volver a la vista normal" onClick={onExit}><ArrowsIn className="size-4" /></button>
      </>} />
      <FloatingComposer threadId={threadId} />
    </div>
  );
}
