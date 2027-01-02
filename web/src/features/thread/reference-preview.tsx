import { ImageOrigin } from "../../components/refs";
import { lazy, Suspense, useEffect, useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { qk } from "../../api/queries/keys";
import { Code, FilePlus, PencilSimple, Play, Quotes } from "@phosphor-icons/react";
import { ReferenceMarkdown } from "../../components/markdown";
import { Icon } from "../../components/icon";
import { ErrorText, iconButton, uuid } from "../../components/ui";
import { addDraftQuote } from "../../lib/draft-quotes";
import { fileBuffers } from "../../lib/files/buffers";
import { ArtifactActionScope } from "../artifacts/artifact-actions";
import { htmlPreview } from "../artifacts/html-source";
import { uploadPdfArtifact } from "../artifacts/pdf-utils";
import type { FileReference } from "./open-reference";
import { showPanelTab } from "./side-panel";
import { openDocument, readDocument } from "./reference-document";

const ArtifactPdf = lazy(() => import("../artifacts/artifact-pdf").then((m) => ({ default: m.ArtifactPdf })));

const isMarkdown = (path: string) => /\.(md|markdown)$/i.test(path);
const isHtml = (path: string) => /\.html?$/i.test(path);

// ReferencePreview shows a file without keeping it: it only becomes an
// artifact when the user saves it.
export function ReferencePreview({ file, project, onSaved }: { project: string | null; file?: FileReference; onSaved: () => void }) {
  const [loaded, setLoaded] = useState<{ file: FileReference; blob: Blob }>();
  const blob = loaded?.file === file ? loaded?.blob : undefined;
  const [error, setError] = useState("");
  useEffect(() => {
    if (!file) return;
    const { thread, path, sourceThread, read } = file;
    setError("");
    const controller = new AbortController();
    void (read ? read() : readDocument(sourceThread ?? thread, path, controller.signal)).then(blob => { if (!controller.signal.aborted) setLoaded({ file, blob }); }).catch((err) => {
      if (!controller.signal.aborted) setError(err instanceof Error ? err.message : "Archivo no disponible.");
    });
    return () => controller.abort();
  }, [file]);

  if (!file) return <p className="p-3 text-sm">Abre el archivo desde el chat.</p>;
  if (error) return <p role="alert" className="p-3 text-sm">{error}</p>;
  if (!blob) return <p className="p-3 text-sm">Cargando…</p>;
  const shared = { file, blob, project, onSaved };
  if (/\.pdf$/i.test(file.path)) return <PdfFile {...shared} />;
  if (blob.type.startsWith("image/")) return <div className="h-full overflow-auto p-3"><Picture blob={blob} /></div>;
  return <TextFile {...shared} />;
}

function Picture({ blob }: { blob: Blob }) {
  const [url, setUrl] = useState("");
  useEffect(() => {
    const src = URL.createObjectURL(blob);
    setUrl(src);
    return () => URL.revokeObjectURL(src);
  }, [blob]);
  return url ? <img src={url} alt="Vista previa" className="mx-auto max-w-full" /> : null;
}

type FileProps = { file: FileReference; blob: Blob; project: string | null; onSaved: () => void };

// FileBar names the file and holds what can be done with it. save keeps it as
// an artifact of the thread and opens it in its own tab.
function FileBar({ file, children, save, onSaved }: { file: FileReference; children?: ReactNode; save: () => Promise<unknown>; onSaved: () => void }) {
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  const keep = async () => {
    setBusy(true);
    setError(undefined);
    try {
      await save();
      void qc.invalidateQueries({ queryKey: qk.artifacts() });
      onSaved();
    } catch (err) {
      setError(err);
      setBusy(false);
    }
  };
  return (
    <div className="@container shrink-0 border-b border-slate-200 dark:border-border" data-quote-ui>
      <div className="flex items-center gap-1.5 px-3 py-2">
        {/* The tab already has its name. */}
        <span className="min-w-0 flex-1 truncate text-xs text-slate-500 dark:text-muted" title={file.path}>Vista previa</span>
        {children}
        {!file.read && (
          <button type="button" className={`${iconButton} max-sm:size-11`} title="Citar archivo" aria-label="Citar archivo"
            onClick={() => addDraftQuote(file.thread, { id: uuid(), text: file.path, reply: "" })}>
            <Icon icon={Quotes} className="size-4" />
          </button>
        )}
        <button type="button" className={`${iconButton} gap-1.5 px-2 text-xs font-medium max-sm:h-11`} title="Guardar como artefacto" aria-label="Guardar como artefacto" disabled={busy} onClick={() => void keep()}>
          <Icon icon={FilePlus} className="size-4" />{busy ? "Guardando…" : <>Guardar<span className="-ml-0.5 hidden @md:inline">como artefacto</span></>}
        </button>
      </div>
      {error ? <div className="px-3 pb-2"><ErrorText error={error} /></div> : null}
    </div>
  );
}

function PdfFile({ file, blob, project, onSaved }: FileProps) {
  const name = file.path.split("/").pop() ?? "documento.pdf";
  const save = () => uploadPdfArtifact({ file: new File([blob], name, { type: "application/pdf" }), threadId: file.thread, projectId: project });
  return (
    <ArtifactActionScope>
      <Suspense fallback={<p className="p-3 text-sm">Cargando…</p>}>
        <ArtifactPdf id="vista-previa" file={blob} header={<FileBar file={file} save={save} onSaved={onSaved} />} />
      </Suspense>
    </ArtifactActionScope>
  );
}

function TextFile({ file, blob, project, onSaved }: FileProps) {
  const { thread, path, sourceThread } = file;
  const [code, setCode] = useState(false);
  const [text, setText] = useState("");
  useEffect(() => {
    let current = true;
    void blob.text().then((value) => { if (current) setText(value); });
    return () => { current = false; };
  }, [blob]);
  const markdown = isMarkdown(path);
  if (!markdown && !isHtml(path)) return <div className="h-full overflow-auto"><pre className="whitespace-pre-wrap break-words p-3 text-sm">{text}</pre></div>;
  const toggleLabel = code ? "Ver vista previa" : "Ver código";
  return (
    <div className="flex h-full min-h-0 flex-col">
      <FileBar file={file} save={() => openDocument(thread, project, path, markdown ? text : undefined, sourceThread)} onSaved={onSaved}>
        <button type="button" className={`${iconButton} max-sm:size-11`} title={toggleLabel} aria-label={toggleLabel} onClick={() => setCode(!code)}>
          <Icon icon={code ? Play : Code} className="size-4" />
        </button>
        {!/^(?:[a-z]:)?\//i.test(path) && (
          <button type="button" className={`${iconButton} max-sm:size-11`} title="Editar" aria-label="Editar" onClick={() => {
            fileBuffers.open(thread, path);
            showPanelTab(thread, "files");
          }}>
            <Icon icon={PencilSimple} className="size-4" />
          </button>
        )}
      </FileBar>
      {/* External documents cannot load other resources; the scripts of a page run in a frame apart. */}
      {!code && !markdown ? <iframe title={path} sandbox="allow-scripts" referrerPolicy="no-referrer" srcDoc={htmlPreview(text)} className="min-h-0 w-full flex-1 border-0 bg-white" /> : (
        <div className="min-h-0 min-w-0 flex-1 overflow-auto p-3">
          {code ? <pre className="whitespace-pre-wrap [overflow-wrap:anywhere] text-sm">{text}</pre> :
            <ImageOrigin.Provider value={{ thread: sourceThread ?? thread, document: path }}>
              <ReferenceMarkdown>{text}</ReferenceMarkdown>
            </ImageOrigin.Provider>}
        </div>
      )}
    </div>
  );
}
