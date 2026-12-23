import { useEffect, useState } from "react";
import Markdown from "react-markdown";
import type { PDFDocumentProxy } from "pdfjs-dist";
import { Button } from "../../components/ui";
import { openPdfDocument, renderPdfPageToPng } from "../artifacts/pdf-utils";

type Reference = { path: string; blob: Blob };

export function ReferencePreview({ file }: { file?: { thread: string; path: string } }) {
  const [blob, setBlob] = useState<Blob>();
  const [error, setError] = useState("");
  useEffect(() => {
    if (!file) return;
    const { thread, path } = file;
    const controller = new AbortController();
    async function load() {
      try {
        const response = await fetch(`/api/threads/${encodeURIComponent(thread)}/reference-preview`, {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ path }), signal: controller.signal,
        });
        if (controller.signal.aborted) return;
        if (!response.ok) {
          const messages: Record<number, string> = {
            400: "Ruta o formato no compatible.",
            403: "Acceso denegado.",
            404: "Archivo no encontrado.",
            413: "Archivo demasiado grande.",
          };
          setError(messages[response.status] ?? "No se pudo abrir el archivo.");
          return;
        }
        const blob = await response.blob();
        if (controller.signal.aborted) return;
        setBlob(blob);
      } catch {
        if (!controller.signal.aborted) setError("Nodo no disponible.");
      }
    }
    void load();
    return () => controller.abort();
  }, [file]);

  if (!file) return <p className="p-3 text-sm">Abre el archivo desde el chat.</p>;
  if (error) return <p role="alert" className="p-3 text-sm">{error}</p>;
  if (!blob) return <p className="p-3 text-sm">Cargando…</p>;
  return (
    <div className="h-full overflow-auto p-3">
      {blob.type === "application/pdf" ? <Pdf blob={blob} />
        : blob.type.startsWith("image/") ? <Picture blob={blob} />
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

function Pdf({ blob }: { blob: Blob }) {
  const [doc, setDoc] = useState<PDFDocumentProxy>();
  const [page, setPage] = useState(1);
  const [image, setImage] = useState<File>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let current = true;
    let loaded: PDFDocumentProxy | undefined;
    void blob.arrayBuffer().then(openPdfDocument).then((pdf) => {
      if (!current) return void pdf.loadingTask.destroy();
      loaded = pdf;
      setDoc(pdf);
    }).catch(() => { if (current) setFailed(true); });
    return () => { current = false; void loaded?.loadingTask.destroy(); };
  }, [blob]);
  useEffect(() => {
    if (!doc) return;
    let current = true;
    void renderPdfPageToPng(doc, page).then((file) => {
      if (current) setImage(file);
    }).catch(() => { if (current) setFailed(true); });
    return () => { current = false; };
  }, [doc, page]);
  if (failed) return <p role="alert">No se pudo mostrar el PDF.</p>;
  if (!doc) return <p>Cargando PDF…</p>;
  const go = (n: number) => { setImage(undefined); setPage(n); };
  return <>
    <div className="mb-3 flex items-center justify-center gap-2 text-sm">
      <Button disabled={page === 1} onClick={() => go(page - 1)}>Anterior</Button>
      <span>{page} / {doc.numPages}</span>
      <Button disabled={page === doc.numPages} onClick={() => go(page + 1)}>Siguiente</Button>
    </div>
    {image && <Picture blob={image} />}
  </>;
}
