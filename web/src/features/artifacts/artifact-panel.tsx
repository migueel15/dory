import { AppWindow,ArrowLeft,ArrowsIn,ArrowsOut,ChatCircleDots,FileHtml,FilePdf,FileText,LinkBreak,Plus,Scribble,UploadSimple } from "@phosphor-icons/react";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useRef,useState } from "react";
import { api,type ArtifactSummary } from "../../api/client";
import { useArtifact,useArtifacts,useThreadArtifacts } from "../../api/queries/artifacts";
import { useCall } from "../../api/queries/hooks";
import { qk } from "../../api/queries/keys";
import { Button,ErrorText,Input,iconButton } from "../../components/ui";
import type { SidePanelState } from "../thread/side-panel";
import { ArtifactApp } from "./artifact-app";
import { ArtifactDoc } from "./artifact-doc";
import { ArtifactPdf } from "./artifact-pdf";
import { ArtifactWhiteboard } from "./artifact-whiteboard";
import { FloatingComposer } from "./floating-composer";
import { uploadPdfArtifact } from "./pdf-utils";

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
  const [uploading, setUploading] = useState(false);
  const [uploadErr, setUploadErr] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const selected = panel.meta[TAB]?.artifact;
  const selectedArtifact = useArtifact(selected ?? "");
  const open = (artifact?: string) => panel.setMeta(TAB, { artifact, full: false });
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
    const knownKind = selectedArtifact.data?.kind ?? linked.data?.find((a) => a.id === selected)?.kind;
    const lead = <button type="button" className={iconButton} title="Artefactos del hilo" aria-label="Artefactos del hilo" onClick={() => open()}><ArrowLeft weight="regular" className="size-4" /></button>;
    const actions = <>
      <button type="button" className={iconButton} title="Pantalla completa" aria-label="Pantalla completa" onClick={() => panel.setMeta(TAB, { full: true })}><ArrowsOut className="size-4" /></button>
      <NewThreadWithArtifact id={selected} />
      {linked.data?.some((a) => a.id === selected) && <button type="button" className={iconButton} title="Desvincular del hilo" aria-label="Desvincular del hilo" onClick={() => unlink.mutate(selected)}><LinkBreak className="size-4" /></button>}
      <ErrorText error={unlink.error} />
    </>;
    if (knownKind === "pdf") {
      return (
        <ArtifactPdf
          id={selected}
          threadId={threadId}
          lead={lead}
          actions={actions}
          initialPage={panel.meta[TAB]?.page ?? 1}
          onPageChange={(page, visiblePages) => panel.setMeta(TAB, { page, visiblePages })}
        />
      );
    }
    if (knownKind === "whiteboard") return <ArtifactWhiteboard id={selected} threadId={threadId} lead={lead} actions={actions} />;
    if (knownKind === "app" || knownKind === "html") return <ArtifactApp id={selected} lead={lead} actions={actions} />;
    return <ArtifactDoc id={selected} lead={lead} actions={actions} />;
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
                <UploadSimple weight="regular" className="size-3.5" />
                {uploading ? "Subiendo…" : "Subir PDF"}
              </Button>
            </>
          )}
          <Button variant="ghost" className="text-xs" onClick={() => setAdding(!adding)}>{adding ? "Cancelar" : <><Plus weight="regular" className="size-3.5" />Añadir</>}</Button>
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
      {a.kind === "pdf" ? <FilePdf className="size-4 shrink-0 text-red-500" /> : a.kind === "whiteboard" ? <Scribble className="size-4 shrink-0" /> : a.kind === "app" ? <AppWindow className="size-4 shrink-0 text-indigo-500" /> : a.kind === "html" ? <FileHtml className="size-4 shrink-0 text-amber-500" /> : <FileText className="size-4 shrink-0" />}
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
  const create = useCall(async (kind: "document" | "whiteboard" | "app" | "html") => {
    const defaultTitle = kind === "whiteboard" ? "Pizarra sin título" : kind === "app" ? "App sin título" : kind === "html" ? "HTML sin título" : "Documento sin título";
    const defaultBody = kind === "app"
      ? `export default function App() {\n  return (\n    <div style={{ padding: 16 }}>\n      <h2>Nueva app</h2>\n      <p>Pide al agente que construya la aplicación aquí.</p>\n    </div>\n  );\n}\n`
      : kind === "html"
        ? `<div style="padding:16px"><h2>Nueva página HTML</h2></div>`
        : "";
    return (await api.artifacts.create({ kind, title: text.trim() || defaultTitle, body: defaultBody, project_id: projectId, thread_id: threadId })).id;
  }, { onSuccess: onAdded });
  const busy = link.isPending || create.isPending;
  return (
    <div className="space-y-2">
      <Input autoFocus value={text} onChange={(e) => setText(e.target.value)} placeholder="Buscar o titular uno nuevo…" aria-label="Buscar artefactos" />
      <div className="flex flex-wrap gap-2">
        <Button onClick={() => create.mutate("document")} disabled={busy}><Plus weight="regular" className="size-4" />Crear documento{text.trim() && ` «${text.trim()}»`}</Button>
        <Button variant="ghost" onClick={() => create.mutate("whiteboard")} disabled={busy}><Scribble weight="regular" className="size-4" />Crear pizarra</Button>
        <Button variant="ghost" onClick={() => create.mutate("app")} disabled={busy}><AppWindow weight="regular" className="size-4" />Crear app</Button>
        <Button variant="ghost" onClick={() => create.mutate("html")} disabled={busy}><FileHtml weight="regular" className="size-4" />Crear HTML</Button>
      </div>
      <ErrorText error={found.error ?? link.error ?? create.error} />
      <ul className="space-y-1">{options.map((a) => <li key={a.id}><Row a={a} onClick={() => link.mutate(a.id)} disabled={busy} /></li>)}</ul>
    </div>
  );
}

// ArtifactFullscreen takes the place of the chat and the panel; the box of the
// thread floats over the artifact.
export function ArtifactFullscreen({ threadId, id, onExit }: { threadId: string; id: string; onExit: () => void }) {
  const a = useArtifact(id).data;
  const actions = <>
    <NewThreadWithArtifact id={id} />
    <button type="button" className={iconButton} title="Volver a la vista normal" aria-label="Volver a la vista normal" onClick={onExit}><ArrowsIn className="size-4" /></button>
  </>;
  return (
    <div className="fixed inset-0 z-[35] flex flex-col bg-slate-50 sm:left-14 dark:bg-canvas">
      {a?.kind === "pdf" ? (
        <ArtifactPdf id={id} threadId={threadId} top bottom="pb-52" actions={actions} />
      ) : a?.kind === "whiteboard" ? (
        <ArtifactWhiteboard id={id} threadId={threadId} top actions={actions} />
      ) : a?.kind === "app" || a?.kind === "html" ? (
        <ArtifactApp id={id} top actions={actions} />
      ) : (
        <ArtifactDoc id={id} top bottom="pb-52" actions={actions} />
      )}
      <FloatingComposer threadId={threadId} disableQuoteSelection />
    </div>
  );
}
