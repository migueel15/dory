import { ArrowSquareOut, DownloadSimple } from "@phosphor-icons/react";
import { Icon } from "../../components/icon";
import { useState } from "react";
import { api, type Message } from "../../api/client";
import { VisualLightbox } from "../../components/visual-lightbox";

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
      {/* The image sets the card width: the footer is a size container, so its
          content adds no width and adapts to what a narrow image leaves. */}
      <div className="inline-flex min-w-40 max-w-full flex-col overflow-hidden rounded-xl border border-slate-200 bg-slate-50/60 dark:border-border dark:bg-surface/60">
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
            className="mx-auto block max-h-[28rem] w-auto max-w-full object-contain"
          />
        </button>
        <div className="@container border-t border-slate-200/80 px-3 py-1.5 text-xs text-slate-500 dark:border-border/80 dark:text-text-secondary">
          <div className="flex items-center justify-between gap-3">
            <span className="min-w-0 truncate" title={ref.name || label}>{ref.name || label}</span>
            <div className="flex shrink-0 items-center gap-1">
              <a
                href={url}
                download={downloadName}
                className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-slate-600 transition-colors hover:bg-slate-200/70 hover:text-slate-900 dark:text-text-secondary dark:hover:bg-raised dark:hover:text-text"
                title="Descargar imagen"
                aria-label="Descargar imagen"
              >
                <Icon icon={DownloadSimple} className="size-3.5" />
                <span className="hidden @2xs:inline">Descargar</span>
              </a>
              <a
                href={url}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-slate-600 transition-colors hover:bg-slate-200/70 hover:text-slate-900 dark:text-text-secondary dark:hover:bg-raised dark:hover:text-text"
                title="Abrir en nueva pestaña"
                aria-label="Abrir en nueva pestaña"
              >
                <Icon icon={ArrowSquareOut} className="size-3.5" />
                <span className="hidden @2xs:inline">Abrir</span>
              </a>
            </div>
          </div>
        </div>
      </div>

      <VisualLightbox
        open={open}
        onClose={() => setOpen(false)}
        title={ref.title || ref.name}
        actions={
          <>
            <a
              href={url}
              download={downloadName}
              aria-label="Descargar imagen"
              title="Descargar imagen"
              className="grid size-7 place-items-center rounded-md text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-900 dark:text-text-secondary dark:hover:bg-raised dark:hover:text-white"
            >
              <Icon icon={DownloadSimple} className="size-4" />
            </a>
            <a
              href={url}
              target="_blank"
              rel="noreferrer"
              aria-label="Abrir en nueva pestaña"
              title="Abrir en nueva pestaña"
              className="grid size-7 place-items-center rounded-md text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-900 dark:text-text-secondary dark:hover:bg-raised dark:hover:text-white"
            >
              <Icon icon={ArrowSquareOut} className="size-4" />
            </a>
          </>
        }
      >
        <img
          src={url}
          alt={label}
          draggable={false}
          className="max-h-[78dvh] max-w-[86vw] object-contain"
        />
      </VisualLightbox>
    </figure>
  );
}
