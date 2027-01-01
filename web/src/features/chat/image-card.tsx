import { ArrowsOutSimple } from "@phosphor-icons/react";
import { useState } from "react";
import { api, type Message } from "../../api/client";
import { useFileMenu } from "../../components/file-menu";
import { Icon } from "../../components/icon";
import { ImageLightbox } from "../../components/image-lightbox";
import { MediaDownload } from "./media-download";
import { renderRef, type Ref } from "./render-ref";

// ImageCard shows the image of a show_image call. The file is stored as a
// thread attachment on the node; the message only carries its reference. In the
// chat it is only the image: its title and its actions are in the enlarged view.

export function imageRef(m: Message): Ref | undefined {
  return renderRef(m, "image_render");
}

export function ImageCard({ m, threadId }: { m: Message; threadId: string }) {
  const ref = imageRef(m);
  const [open, setOpen] = useState(false);
  const menu = useFileMenu();

  if (!ref || !threadId) return null;

  const url = api.attachmentUrl(threadId, ref.attachment_id);
  const label = ref.title || ref.name || "Imagen";
  const downloadName = ref.name || "imagen";

  return (
    <figure className="group/media relative my-2 w-fit max-w-full">
      <button type="button" onClick={() => setOpen(true)}
        {...menu.props({ url, name: downloadName, image: true }, [{ label: "Ampliar", icon: <Icon icon={ArrowsOutSimple} className="size-4" />, run: () => setOpen(true) }])}
        aria-label={`Ampliar ${label}`} className="block max-w-full cursor-pointer rounded-xl">
        <img src={url} alt={label} loading="lazy" className="block max-h-[28rem] w-auto max-w-full rounded-xl object-contain" />
      </button>
      {/* On a touch screen, a tap opens the image, and the download is there. */}
      <MediaDownload url={url} name={downloadName} label="Descargar imagen" className="[@media(hover:none)]:hidden" />

      <ImageLightbox open={open} onClose={() => setOpen(false)} src={url} title={label} name={downloadName} />
      {menu.node}
    </figure>
  );
}
