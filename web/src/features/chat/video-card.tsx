import { useState } from "react";
import { api, type Message } from "../../api/client";
import { useFileMenu } from "../../components/file-menu";
import { MediaDownload } from "./media-download";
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
  const menu = useFileMenu();

  if (!ref || !threadId) return null;

  const url = api.attachmentUrl(threadId, ref.attachment_id);
  const label = ref.title || ref.name || "Vídeo";
  const downloadName = ref.name || "video";

  return (
    <figure className="group/media relative my-2 w-fit max-w-full">
      {failed ? (
        <div className="grid min-h-40 place-items-center rounded-xl border border-slate-200 px-14 py-8 text-sm text-slate-500 dark:border-border dark:text-muted">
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
          {...menu.props({ url, name: downloadName })}
          className="block max-h-[28rem] w-auto max-w-full rounded-xl bg-black object-contain"
        />
      )}
      <MediaDownload url={url} name={downloadName} label="Descargar vídeo" />
      {menu.node}
    </figure>
  );
}
