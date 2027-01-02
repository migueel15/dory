import { ArrowLeft,ChatCircleDots,LinkBreak,Plus,UploadSimple } from "@phosphor-icons/react";
import { ArtifactIcon } from "../../components/artifact-kind";
import type { ContextAction } from "../../components/context-menu";
import { Icon } from "../../components/icon";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useRef,useState } from "react";
import { api,type ArtifactSummary } from "../../api/client";
import { useArtifacts,useThreadArtifacts } from "../../api/queries/artifacts";
import { useCall } from "../../api/queries/hooks";
import { qk } from "../../api/queries/keys";
import { Button,ErrorText,Input,iconButton } from "../../components/ui";
import { artifactOf,artifactTab } from "../thread/panel-state";
import { useFoldedTools } from "../thread/panel-bar";
import type { SidePanelState } from "../thread/side-panel";
import { ArtifactActionScope } from "./artifact-actions";
import { ArtifactBody } from "./artifact-body";
import { uploadPdfArtifact } from "./pdf-utils";

// ArtifactsPanel is a tab with an artifact or, without one, the list of those
// linked to the thread, which turns into the one chosen.
export function ArtifactsPanel({ tab, threadId, projectId, panel }: { tab: string; threadId: string; projectId: string | null; panel: SidePanelState }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const folded = useFoldedTools();
  const linked = useThreadArtifacts(threadId);
  const [adding, setAdding] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [uploadErr, setUploadErr] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const selected = artifactOf(tab);
  const open = (artifact?: string) => panel.swap(tab, artifact ? artifactTab(artifact) : "artifacts");
  const refresh = () => qc.invalidateQueries({ queryKey: qk.artifacts() });
  const unlink = useCall((id: string) => api.artifacts.unlink(threadId, id), { onSuccess: () => { open(); return refresh(); } });

  const onPdfPick = async (file: File | undefined) => {
    if (!file) return;
    setUploading(true);
    setUploadErr(null);
    try {
      await uploadPdfArtifact({ file, threadId, projectId });
      void refresh();
    } catch (err) {
      setUploadErr(err instanceof Error ? err.message : String(err));
    } finally {
      setUploading(false);
      if (fileInput.current) fileInput.current.value = "";
    }
  };

  if (selected) {
    const knownKind = linked.data?.find((a) => a.id === selected)?.kind;
    const lead = <button type="button" className={`${iconButton} max-sm:size-11`} title="Artefactos del hilo" aria-label="Artefactos del hilo" onClick={() => open()}><Icon icon={ArrowLeft} className="size-4" /></button>;
    const act: ContextAction[] = [
      { label: "Nuevo hilo con este artefacto", icon: <Icon icon={ChatCircleDots} className="size-4" />, run: () => void navigate({ to: "/artifacts/$id", params: { id: selected }, search: { new: true } }) },
      ...(linked.data?.some((a) => a.id === selected) ? [{ label: "Desvincular del hilo", icon: <Icon icon={LinkBreak} className="size-4" />, run: () => unlink.mutate(selected) }] : []),
    ];
    const actions = act.map(({ label, icon, run }) => <button key={label} type="button" className={iconButton} title={label} aria-label={label} onClick={run}>{icon}</button>);
    return <ArtifactActionScope key={selected} threadId={threadId}>
      <ErrorText error={unlink.error} />
      <ArtifactBody id={selected} kind={knownKind} threadId={threadId} titled lead={lead} actions={actions} more={folded ? act : undefined}
        initialPage={panel.meta[tab]?.page ?? 1} onPageChange={(page, visiblePages) => panel.setMeta(tab, { page, visiblePages })} />
    </ArtifactActionScope>;
  }
  return (
    <div className="space-y-3 p-3">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-sm font-semibold">{adding ? "Añadir un artefacto" : "Artefactos del hilo"}</h2>
        <div className="flex items-center gap-1">
          {!adding && (
            <>
              <input
                ref={fileInput}
                type="file"
                accept="application/pdf,.pdf"
                className="hidden"
                onChange={(e) => void onPdfPick(e.target.files?.[0])}
              />
              <Button variant="ghost" className="text-xs" disabled={uploading} onClick={() => fileInput.current?.click()}>
                <Icon icon={UploadSimple} className="size-3.5" />
                {uploading ? "Subiendo…" : "Subir PDF"}
              </Button>
            </>
          )}
          <Button variant="ghost" className="text-xs" onClick={() => setAdding(!adding)}>{adding ? "Cancelar" : <><Icon icon={Plus} className="size-3.5" />Añadir</>}</Button>
        </div>
      </div>
      {adding ? <AddArtifact threadId={threadId} projectId={projectId} linked={linked.data ?? []} onAdded={(id) => { setAdding(false); open(id); void refresh(); }} />
        : <>
          <ErrorText error={uploadErr ?? linked.error} />
          {linked.data?.length === 0 && <p className="text-sm text-slate-500 dark:text-muted">Ningún artefacto vinculado. Añade uno, sube un PDF o pide al agente que lo cree.</p>}
          <ul className="space-y-1">{linked.data?.map((a) => <li key={a.id}><Row a={a} onClick={() => open(a.id)} /></li>)}</ul>
        </>}
    </div>
  );
}

function Row({ a, onClick, disabled }: { a: ArtifactSummary; onClick: () => void; disabled?: boolean }) {
  const pages = a.kind === "pdf" ? (a as { metadata?: { pages?: number } }).metadata?.pages : undefined;
  return (
    <button type="button" onClick={onClick} disabled={disabled} className="flex w-full items-center gap-2 rounded-md px-2 py-2 text-left text-sm hover:bg-slate-100 disabled:opacity-50 dark:hover:bg-raised">
      <ArtifactIcon kind={a.kind} />
      <span className="min-w-0 flex-1 truncate">{a.title}</span>
      {pages ? <span className="shrink-0 text-xs text-slate-500 dark:text-muted">{pages} p.</span> : null}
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
  const create = useCall(async (kind: "document" | "whiteboard" | "app") => {
    const defaultTitle = kind === "whiteboard" ? "Pizarra sin título" : kind === "app" ? "App sin título" : "Documento sin título";
    const defaultBody = kind === "app"
      ? `export default function App() {\n  return (\n    <div style={{ padding: 16 }}>\n      <h2>Nueva app</h2>\n      <p>Pide al agente que construya la aplicación aquí.</p>\n    </div>\n  );\n}\n`
      : "";
    return (await api.artifacts.create({ kind, title: text.trim() || defaultTitle, body: defaultBody, project_id: projectId, thread_id: threadId })).id;
  }, { onSuccess: onAdded });
  const busy = link.isPending || create.isPending;
  return (
    <div className="space-y-2">
      <Input autoFocus value={text} onChange={(e) => setText(e.target.value)} placeholder="Buscar o titular uno nuevo…" aria-label="Buscar artefactos" />
      <div className="flex flex-wrap gap-2">
        <Button onClick={() => create.mutate("document")} disabled={busy}><Icon icon={Plus} className="size-4" />Crear documento{text.trim() && ` «${text.trim()}»`}</Button>
        <Button variant="ghost" onClick={() => create.mutate("whiteboard")} disabled={busy}><ArtifactIcon kind="whiteboard" />Crear pizarra</Button>
        <Button variant="ghost" onClick={() => create.mutate("app")} disabled={busy}><ArtifactIcon kind="app" />Crear app</Button>
      </div>
      <ErrorText error={found.error ?? link.error ?? create.error} />
      <ul className="space-y-1">{options.map((a) => <li key={a.id}><Row a={a} onClick={() => link.mutate(a.id)} disabled={busy} /></li>)}</ul>
    </div>
  );
}
