// normalizeHtmlImages converts raw HTML <img> tags (including those wrapped in
// <picture> or <a>, as GitHub inserts for uploaded images) into Markdown image
// syntax outside code blocks and inline code, so react-markdown renders them
// through RefImg with URL sanitization and lightbox support.

const HTML_ENTITIES: Record<string, string> = {
  "&amp;": "&",
  "&quot;": '"',
  "&#39;": "'",
  "&lt;": "<",
  "&gt;": ">",
};

const decodeEntities = (value: string) =>
  value.replace(/&(?:amp|quot|#39|lt|gt);/gi, (m) => HTML_ENTITIES[m.toLowerCase()] ?? m);

const readAttr = (attrs: string, name: string): string | undefined => {
  const re = new RegExp(`(?:^|[\\s/])${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'=<>\\x60]+))`, "i");
  const match = re.exec(attrs);
  if (!match) return undefined;
  return decodeEntities(match[1] ?? match[2] ?? match[3] ?? "");
};

const formatUrl = (url: string): string => {
  const trimmed = url.trim();
  return /[\s()]/.test(trimmed) ? `<${trimmed.replace(/[<>]/g, encodeURIComponent)}>` : trimmed;
};

const formatAlt = (alt: string): string =>
  alt.replace(/\r?\n/g, " ").replace(/[[\]]/g, "\\$&");

const imgTagToMarkdown = (attrs: string): string | undefined => {
  const src = readAttr(attrs, "src")?.trim();
  if (!src) return undefined;
  const alt = formatAlt(readAttr(attrs, "alt") ?? "");
  return `![${alt}](${formatUrl(src)})`;
};

export function normalizeHtmlImages(md: string): string {
  if (!/<(?:img|picture)\b/i.test(md)) return md;
  const parts = md.split(/(```[\s\S]*?```|~~~[\s\S]*?~~~|`[^`\n]+`)/g);
  return parts
    .map((part, idx) => {
      if (idx % 2 === 1) return part;
      return part
        .replace(/<picture\b[^>]*>([\s\S]*?)<\/picture>/gi, (full, inner: string) => {
          const img = /<img\b[^>]*\/?>/i.exec(inner);
          return img ? img[0] : full;
        })
        .replace(/<a\b([^>]*)>\s*<img\b([^>]*?)\/?>\s*<\/a>/gi, (full, aAttrs: string, imgAttrs: string) => {
          const href = readAttr(aAttrs, "href")?.trim();
          const img = imgTagToMarkdown(imgAttrs);
          return href && img ? `[${img}](${formatUrl(href)})` : full;
        })
        .replace(/<img\b([^>]*?)\/?>/gi, (full, attrs: string) => imgTagToMarkdown(attrs) ?? full);
    })
    .join("");
}
