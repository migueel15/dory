import { useEffect, useState } from "react";
import Markdown from "react-markdown";
import type { PDFDocumentProxy } from "pdfjs-dist";
import { Button } from "../../components/ui";
import { openPdfDocument, renderPdfPageToPng } from "../artifacts/pdf-utils";

type Reference = { path: string; blob: Blob };

export function ReferencePreview({ file }: { file?: Reference }) {
  if (!file) return <p className="p-4 text-sm">Vuelve a pulsar la referencia en el chat para abrir el archivo.</p>;
  return (
    <section className="flex h-full min-h-0 flex-col">
      <header className="border-b p-3 text-xs">
        <p>Archivo externo · Solo lectura</p>
        <p className="mt-1 break-all font-mono" dir="ltr">{file.path}</p>
      </header>
      <div className="min-h-0 flex-1 overflow-auto p-3" key={file.path}>
        {file.blob.type === "application/pdf" ? <Pdf blob={file.blob} />
          : file.blob.type.startsWith("image/") ? <Picture blob={file.blob} />
          : <TextDocument file={file} />}
      </div>
    </section>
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

function TextDocument({ file }: { file: Reference }) {
  const [text, setText] = useState("");
  useEffect(() => {
    let current = true;
    void file.blob.text().then((value) => { if (current) setText(value); });
    return () => { current = false; };
  }, [file]);
  // External documents cannot load other resources or run scripts.
  if (/\.(md|markdown)$/i.test(file.path)) {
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
