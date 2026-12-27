import { ImageOrigin, RefImg } from "../../components/refs";
import { useEffect, useState } from "react";
import Markdown from "react-markdown";
import { useQueryClient } from "@tanstack/react-query";
import { qk } from "../../api/queries/keys";
import { Code, FilePlus, PencilSimple, Play, Quotes } from "@phosphor-icons/react";
import { Icon } from "../../components/icon";
import { iconButton, uuid } from "../../components/ui";
import { addDraftQuote } from "../../lib/draft-quotes";
import { fileBuffers } from "../../lib/files/buffers";
import { showPanelTab } from "./side-panel";
import { openDocument, readDocument } from "./reference-document";

type Reference = { sourceThread?: string; path: string; blob: Blob; thread: string; project: string | null };

export function ReferencePreview({ file, project }: { project: string | null; file?: { thread: string; path: string; sourceThread?: string } }) {
  const [loaded, setLoaded] = useState<{ key: string; blob: Blob }>();
  const key = JSON.stringify([file?.sourceThread ?? file?.thread, file?.path]);
  const blob = loaded?.key === key ? loaded.blob : undefined;
  const [error, setError] = useState("");
  useEffect(() => {
    if (!file) return;
    const { thread, path, sourceThread } = file;
    setError("");
    const controller = new AbortController();
    void readDocument(sourceThread ?? thread, path, controller.signal).then(blob => { if (!controller.signal.aborted) setLoaded({ key, blob }); }).catch((err) => {
      if (!controller.signal.aborted) setError(err instanceof Error ? err.message : "Archivo no disponible.");
    });
    return () => controller.abort();
  }, [file, key]);

  if (!file) return <p className="p-3 text-sm">Abre el archivo desde el chat.</p>;
  if (error) return <p role="alert" className="p-3 text-sm">{error}</p>;
  if (!blob) return <p className="p-3 text-sm">Cargando…</p>;
  return (
    <div className="h-full overflow-auto">
      {blob.type.startsWith("image/") ? <div className="p-3"><Picture blob={blob} /></div>
        : <TextDocument key={key} sourceThread={file.sourceThread} project={project} thread={file.thread} path={file.path} blob={blob} />}
    </div>
  );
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

function TextDocument({ sourceThread, path, blob, thread, project }: Reference) {
  const qc = useQueryClient();
  const [code, setCode] = useState(false);
  const [error, setError] = useState("");
  const [text, setText] = useState("");
  useEffect(() => {
    let current = true;
    void blob.text().then((value) => { if (current) setText(value); });
    return () => { current = false; };
  }, [blob]);
  // External documents cannot load other resources or run scripts.
  if (/\.(md|markdown)$/i.test(path)) {
    const convert = async () => {
      try {
        await openDocument(thread, project, path, text, sourceThread);
        void qc.invalidateQueries({ queryKey: qk.artifacts() });
      } catch {
        setError("No se pudo crear el artefacto.");
      }
    };
    const toggleLabel = code ? "Ver vista previa" : "Ver código";
    return (
      <div className="flex h-full min-h-0 flex-col">
        <div className="flex shrink-0 items-center gap-1.5 border-b border-slate-200 px-3 py-2 dark:border-border" data-quote-ui>
          <h2 className="min-w-0 flex-1 truncate text-sm font-semibold" title={path}>{path.split("/").pop()}</h2>
          <button type="button" className={iconButton} title={toggleLabel} aria-label={toggleLabel} onClick={() => setCode(!code)}>
            <Icon icon={code ? Play : Code} className="size-4" />
          </button>
          <button type="button" className={iconButton} title="Citar archivo" aria-label="Citar archivo"
            onClick={() => addDraftQuote(thread, { id: uuid(), text: path, reply: "" })}>
            <Icon icon={Quotes} className="size-4" />
          </button>
          <button type="button" className={iconButton} title="Crear artefacto" aria-label="Crear artefacto"
            disabled={!text.trim()} onClick={() => void convert()}>
            <Icon icon={FilePlus} className="size-4" />
          </button>
          {!/^(?:[a-z]:)?\//i.test(path) && (
            <button type="button" className={iconButton} title="Editar" aria-label="Editar" onClick={() => {
              fileBuffers.open(thread, path);
              showPanelTab(thread, "files");
            }}>
              <Icon icon={PencilSimple} className="size-4" />
            </button>
          )}
        </div>
        <div className="min-h-0 flex-1 overflow-auto p-3">
          {error && <p role="alert">{error}</p>}
          {code ? <pre className="whitespace-pre-wrap break-words text-sm">{text}</pre> :
            <article className="prose dark:prose-invert max-w-none break-words">
              <ImageOrigin.Provider value={{ thread: sourceThread ?? thread, document: path }}>
                <Markdown skipHtml components={{ img: RefImg, a: ({ children }) => <span>{children}</span> }}>{text}</Markdown>
              </ImageOrigin.Provider>
            </article>}
        </div>
      </div>
    );
  }
  return <pre className="whitespace-pre-wrap break-words p-3 text-sm">{text}</pre>;
}
