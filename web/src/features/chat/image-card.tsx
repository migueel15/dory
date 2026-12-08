import { ArrowSquareOut, DownloadSimple, X } from "@phosphor-icons/react";
import { useEffect, useRef, useState } from "react";
import { api, type Message } from "../../api/client";

// ImageCard shows the image of a show_image call. The file is stored as a
// thread attachment on the node; the message only carries its reference.

type Ref = { attachment_id: string; name?: string; title?: string };

// imageRef finds the reference in the tool's result, whatever wraps it: plain
// JSON, an MCP result, a code-mode script output, or JSON escaped as a string
// inside any of those. Any tool whose result carries one counts as an image.
export function imageRef(m: Message): Ref | undefined {
  if (m.role !== "tool") return undefined;
  const sources = [m.text, m.detail, m.title, m.tool?.command].filter(
    (s): s is string => typeof s === "string" && s.includes("image_render"),
  );
  if (!sources.length) return undefined;
  const valid = (r: any): Ref | undefined =>
    typeof r?.attachment_id === "string" && /^[\w-]+$/.test(r.attachment_id) ? r : undefined;
  const walk = (v: any, depth: number): Ref | undefined => {
    if (depth > 8 || v == null) return undefined;
    if (typeof v === "string") {
      if (!v.includes("image_render")) return undefined;
      const end = Math.max(v.lastIndexOf("}"), v.lastIndexOf("]"));
      for (let at = 0; at < end; at++) {
        if (v[at] !== "{" && v[at] !== "[") continue;
        let parsed: unknown;
        try { parsed = JSON.parse(v.slice(at, end + 1)); } catch { continue; }
        const r = walk(parsed, depth + 1);
        if (r) return r;
      }
      return undefined;
    }
    if (Array.isArray(v)) {
      for (const x of v) { const r = walk(x, depth + 1); if (r) return r; }
      return undefined;
    }
    if (typeof v === "object") {
      const r = valid(v.image_render);
      if (r) return r;
      for (const x of Object.values(v)) { const f = walk(x, depth + 1); if (f) return f; }
    }
    return undefined;
  };
  for (const s of sources) {
    const r = walk(s, 0);
    if (r) return r;
  }
  return undefined;
}

export function ImageCard({ m, threadId }: { m: Message; threadId: string }) {
  const ref = imageRef(m);
  const [open, setOpen] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    if (open && dialog.current && !dialog.current.open) {
      dialog.current.showModal();
    }
  }, [open]);

  if (!ref || !threadId) return null;

  const url = api.attachmentUrl(threadId, ref.attachment_id);
  const label = ref.title || ref.name || "Imagen";
  const downloadName = ref.name || "imagen";

  return (
    <figure className="my-2 max-w-full">
      {ref.title && (
        <figcaption className="mb-1.5 text-[0.8125rem] text-slate-500 dark:text-muted">
          {ref.title}
        </figcaption>
      )}
      <div className="inline-flex max-w-full flex-col overflow-hidden rounded-xl border border-slate-200 bg-slate-50/60 dark:border-border dark:bg-surface/60">
        <button
          type="button"
          onClick={() => setOpen(true)}
          title={label}
          aria-label={`Ampliar ${label}`}
          className="block max-w-full cursor-zoom-in overflow-hidden bg-transparent p-0"
        >
          <img
            src={url}
            alt={label}
            loading="lazy"
            className="block max-h-[28rem] w-auto max-w-full object-contain"
          />
        </button>
        <div className="flex items-center justify-between gap-3 border-t border-slate-200/80 px-3 py-1.5 text-xs text-slate-500 dark:border-border/80 dark:text-text-secondary">
          <span className="min-w-0 truncate">{ref.name || label}</span>
          <div className="flex shrink-0 items-center gap-1">
            <a
              href={url}
              download={downloadName}
              className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-slate-600 transition-colors hover:bg-slate-200/70 hover:text-slate-900 dark:text-text-secondary dark:hover:bg-raised dark:hover:text-text"
              title="Descargar imagen"
            >
              <DownloadSimple className="size-3.5" />
              <span>Descargar</span>
            </a>
            <a
              href={url}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-slate-600 transition-colors hover:bg-slate-200/70 hover:text-slate-900 dark:text-text-secondary dark:hover:bg-raised dark:hover:text-text"
              title="Abrir en nueva pestaña"
            >
              <ArrowSquareOut className="size-3.5" />
              <span>Abrir</span>
            </a>
          </div>
        </div>
      </div>

      {open && (
        <dialog
          ref={dialog}
          aria-label={label}
          onClose={() => setOpen(false)}
          onClick={(event) => { if (event.target === event.currentTarget) event.currentTarget.close(); }}
          className="m-auto max-h-[92dvh] max-w-[94vw] overflow-hidden rounded-xl bg-white text-slate-900 backdrop:bg-black/75 dark:bg-surface dark:text-text"
        >
          <div className="flex items-center justify-between gap-4 border-b border-slate-200 px-3 py-2 dark:border-border">
            <span className="min-w-0 truncate text-sm font-medium">{label}</span>
            <div className="flex shrink-0 items-center gap-1">
              <a
                href={url}
                download={downloadName}
                aria-label="Descargar imagen"
                title="Descargar imagen"
                className="grid size-7 place-items-center rounded-md text-slate-500 hover:bg-slate-100 hover:text-slate-900 dark:text-text-secondary dark:hover:bg-raised dark:hover:text-white"
              >
                <DownloadSimple className="size-4" />
              </a>
              <a
                href={url}
                target="_blank"
                rel="noreferrer"
                aria-label="Abrir en nueva pestaña"
                title="Abrir en nueva pestaña"
                className="grid size-7 place-items-center rounded-md text-slate-500 hover:bg-slate-100 hover:text-slate-900 dark:text-text-secondary dark:hover:bg-raised dark:hover:text-white"
              >
                <ArrowSquareOut className="size-4" />
              </a>
              <button
                type="button"
                aria-label="Cerrar imagen"
                onClick={() => dialog.current?.close()}
                className="grid size-7 place-items-center rounded-md text-slate-400 hover:bg-slate-100 hover:text-slate-900 dark:hover:bg-raised dark:hover:text-white"
              >
                <X weight="regular" className="size-4" />
              </button>
            </div>
          </div>
          <img
            src={url}
            alt={label}
            className="max-h-[82dvh] max-w-full object-contain"
          />
        </dialog>
      )}
    </figure>
  );
}
