import { useEffect, useState } from "react";
import Markdown from "react-markdown";
import { useQueryClient } from "@tanstack/react-query";
import { qk } from "../../api/queries/keys";
import { Button, uuid } from "../../components/ui";
import { addDraftQuote } from "../../lib/draft-quotes";
import { fileBuffers } from "../../lib/files/buffers";
import { showPanelTab } from "./side-panel";
import { openDocument, readDocument } from "./reference-document";

type Reference = { path: string; blob: Blob; thread: string; project: string | null };

export function ReferencePreview({ file, project }: { project: string | null; file?: { thread: string; path: string } }) {
  const [blob, setBlob] = useState<Blob>();
  const [error, setError] = useState("");
  useEffect(() => {
    if (!file) return;
    const { thread, path } = file;
    const controller = new AbortController();
    void readDocument(thread, path, controller.signal).then(setBlob).catch((err) => {
      if (!controller.signal.aborted) setError(err instanceof Error ? err.message : "Archivo no disponible.");
    });
    return () => controller.abort();
  }, [file]);

  if (!file) return <p className="p-3 text-sm">Abre el archivo desde el chat.</p>;
  if (error) return <p role="alert" className="p-3 text-sm">{error}</p>;
  if (!blob) return <p className="p-3 text-sm">Cargando…</p>;
  return (
    <div className="h-full overflow-auto p-3">
      {blob.type.startsWith("image/") ? <Picture blob={blob} />
        : <TextDocument project={project} thread={file.thread} path={file.path} blob={blob} />}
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

function TextDocument({ path, blob, thread, project }: Reference) {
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
        await openDocument(thread, project, path, text);
        void qc.invalidateQueries({ queryKey: qk.artifacts() });
      } catch {
        setError("No se pudo crear el artefacto.");
      }
    };
    return <>
      <div className="mb-3 flex flex-wrap items-center gap-1 text-xs" data-quote-ui>
        <Button variant="ghost" onClick={() => setCode(!code)}>{code ? "Ver documento" : "Ver código"}</Button>
        <Button variant="ghost" onClick={() => addDraftQuote(thread, { id: uuid(), text: path, reply: "" })}>Citar archivo</Button>
        <Button variant="ghost" disabled={!text.trim()} onClick={() => void convert()}>Crear artefacto</Button>
        {!/^(?:[a-z]:)?\//i.test(path) && <Button variant="ghost" onClick={() => {
          fileBuffers.open(thread, path);
          showPanelTab(thread, "files");
        }}>Editar</Button>}
      </div>
      {error && <p role="alert">{error}</p>}
      {code ? <pre className="whitespace-pre-wrap break-words text-sm">{text}</pre> :
        <article className="prose dark:prose-invert max-w-none break-words">
          <Markdown skipHtml components={{ img: ({ alt }) => <span>{alt}</span>, a: ({ children }) => <span>{children}</span> }}>{text}</Markdown>
        </article>}
    </>;
  }
  return <pre className="whitespace-pre-wrap break-words text-sm">{text}</pre>;
}
