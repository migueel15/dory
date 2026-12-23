import { useEffect, useState } from "react";
import Markdown from "react-markdown";
import { readReference } from "./read-reference";

type Reference = { path: string; blob: Blob };

export function ReferencePreview({ file }: { file?: { thread: string; path: string } }) {
  const [blob, setBlob] = useState<Blob>();
  const [error, setError] = useState("");
  useEffect(() => {
    if (!file) return;
    const { thread, path } = file;
    const controller = new AbortController();
    void readReference(thread, path, controller.signal).then(setBlob).catch((err) => {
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
        : <TextDocument path={file.path} blob={blob} />}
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

function TextDocument({ path, blob }: Reference) {
  const [text, setText] = useState("");
  useEffect(() => {
    let current = true;
    void blob.text().then((value) => { if (current) setText(value); });
    return () => { current = false; };
  }, [blob]);
  // External documents cannot load other resources or run scripts.
  if (/\.(md|markdown)$/i.test(path)) {
    return <article className="prose dark:prose-invert max-w-none break-words">
      <Markdown skipHtml components={{ img: ({ alt }) => <span>{alt}</span>, a: ({ children }) => <span>{children}</span> }}>{text}</Markdown>
    </article>;
  }
  return <pre className="whitespace-pre-wrap break-words text-sm">{text}</pre>;
}
