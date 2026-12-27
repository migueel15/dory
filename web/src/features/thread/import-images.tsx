import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { renderToStaticMarkup } from "react-dom/server";
import { importImage, localImage, readImage, remoteImage } from "../../lib/image-source";

// Take offsets from the same parser as the reader. A shared definition may
// also be used by a link, so replace image occurrences, never definitions.
export async function importImages(markdown: string, thread: string, document: string) {
  const images: { start: number; end: number; src: string; alt: string }[] = [];
  renderToStaticMarkup(<Markdown skipHtml remarkPlugins={[remarkGfm]} urlTransform={(url, key) => key === "src" ? url : ""}
    components={{ img: ({ node, src, alt }) => {
      const start = node?.position?.start.offset, end = node?.position?.end.offset;
      if (typeof src === "string" && start != null && end != null && (localImage(src) || remoteImage(src))) {
        images.push({ start, end, src, alt: alt ?? "" });
      }
      return null;
    } }}>{markdown}</Markdown>);
  const imported = new Map<string, string>();
  let body = markdown;
  for (const { start, end, src, alt } of images.sort((a, b) => b.start - a.start)) {
    let ref = imported.get(src);
    if (!ref) {
      // Only a previously consented, cached HTTPS resource can be copied here.
      try {
        ref = await importImage(await readImage(src, thread, document));
      } catch (error) {
        if (remoteImage(src)) continue;
        throw error;
      }
      imported.set(src, ref);
    }
    body = body.slice(0, start) + "![" + alt.replace(/[\\[\]]/g, "\\$&") + "](" + ref + ")" + body.slice(end);
  }
  return body;
}
