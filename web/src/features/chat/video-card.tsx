import { ArrowSquareOut, DownloadSimple } from "@phosphor-icons/react";
import { Icon } from "../../components/icon";
import { useState } from "react";
import { api, type Message } from "../../api/client";
import { renderRef, type Ref } from "./render-ref";

// VideoCard shows the video of a browser_record_stop or show_video call. The
// file is stored as a thread attachment on the node; the message only carries
// its reference.

export function videoRef(m: Message): Ref | undefined {
  return renderRef(m, "video_render");
}

export function VideoCard({ m, threadId }: { m: Message; threadId: string }) {
  const ref = videoRef(m);
  const [failed, setFailed] = useState(false);

  if (!ref || !threadId) return null;

  const url = api.attachmentUrl(threadId, ref.attachment_id);
  const label = ref.title || ref.name || "Vídeo";
  const downloadName = ref.name || "video";

  return (
    <figure className="my-2 max-w-full">
      {ref.title && (
        <figcaption className="mb-1.5 text-[0.8125rem] text-slate-500 dark:text-muted">
          {ref.title}
        </figcaption>
      )}
      <div className="inline-flex min-w-40 max-w-full flex-col overflow-hidden rounded-xl border border-slate-200 bg-slate-50/60 dark:border-border dark:bg-surface/60">
        {failed ? (
          <div className="grid min-h-40 place-items-center px-6 py-8 text-sm text-slate-500 dark:text-muted">
            No se pudo cargar el vídeo
          </div>
        ) : (
          <video
            src={url}
            controls
            playsInline
            preload="metadata"
            aria-label={label}
            onError={() => setFailed(true)}
            className="mx-auto block max-h-[28rem] w-auto max-w-full bg-black object-contain"
          />
        )}
        <div className="@container border-t border-slate-200/80 px-3 py-1.5 text-xs text-slate-500 dark:border-border/80 dark:text-text-secondary">
          <div className="flex items-center justify-between gap-3">
            <span className="min-w-0 truncate" title={ref.name || label}>{ref.name || label}</span>
            <div className="flex shrink-0 items-center gap-1">
              <a
                href={url}
                download={downloadName}
                className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-slate-600 transition-colors hover:bg-slate-200/70 hover:text-slate-900 dark:text-text-secondary dark:hover:bg-raised dark:hover:text-text"
                title="Descargar vídeo"
                aria-label="Descargar vídeo"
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
    </figure>
  );
}
