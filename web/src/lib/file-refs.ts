// A file reference: path, path:12, path:12-20, path#L12 or path#L12-L20, a
// file:// URL, or a GitHub blob link to a file. The path needs a folder or an extension.
export type FileRef = { path: string; line?: number; end?: number };

const BLOB = /^https?:\/\/github\.com\/[\w.-]+\/[\w.-]+\/blob\/[^/]+\/(.+)$/;
const DRIVE = /^[A-Za-z]:[\\/]/;
const refPattern = (seg: string) => new RegExp(
  `^(?:\\./)?((?:(?:[A-Za-z]:)?/)?${seg}(?:/${seg})*\\.[A-Za-z][\\p{L}\\p{N}_]*|(?:(?:[A-Za-z]:)?/)?${seg}(?:/${seg})+)(?:(?::|#L)(\\d+)(?:-L?(\\d+)|:\\d+)?)?$`, "u");
const STRICT = refPattern("[\\p{L}\\p{M}\\p{N}_@.~+-]+");
// The target of a link is known to be one path, so it can have spaces and symbols.
const LOOSE = refPattern("[^/\\\\:*?\"<>|#\\n]+");

// localUrl gives a local path or file:// URL its canonical form, so that a
// Windows drive is not taken for the scheme of a URL. Other URLs give undefined.
export function localUrl(url: string): string | undefined {
  const path = url.replace(/%5C/gi, "\\");
  if (DRIVE.test(path)) return `file:///${path.replace(/\\/g, "/")}`;
  if (!/^file:\/\//i.test(path)) return undefined;
  return path.replace(/\\/g, "/").replace(/^file:\/\/([A-Za-z]:\/)/i, "file:///$1");
}

export function parseFileRef(raw: string, link = false): FileRef | undefined {
  let text = raw.trim().replace(BLOB, "$1");
  if (link || /^file:\/\//i.test(text)) {
    try { text = decodeURIComponent(text); } catch { /* keep raw */ }
  }
  text = text.replace(/\\/g, "/");
  if (/^file:\/\//i.test(text)) {
    link = true;
    text = text.replace(/^file:\/\/(?:localhost(?=\/))?/i, "");
  } else if (/^[a-z]+:\/\//i.test(text)) {
    return undefined;
  }
  text = text.replace(/^\/([A-Za-z]:\/)/, "$1");
  const m = (link || DRIVE.test(text) ? LOOSE : STRICT).exec(text);
  if (!m) return undefined;
  const line = m[2] ? Number(m[2]) : undefined;
  return { path: m[1], line, end: m[3] ? Number(m[3]) : line };
}

const CODE = /(```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$)|`[^`\n]+`)/g;
const LINK = /(\[(?:[^[\]\n]|\[[^[\]\n]*\])*\]\()(<[^<>\n]+>|(?:[^()\n]|\([^()\n]*\))+)\)/g;

// linkifyLocalPaths repairs links to files that Markdown does not read as
// written: a space ends the target, and a backslash escapes what follows.
export function linkifyLocalPaths(md: string): string {
  if (!md.includes("](")) return md;
  return md.split(CODE).map((part, i) => i % 2 ? part : part.replace(LINK, (all, open: string, inner: string) => {
    const [, target, title = ""] = /^(.*?)(\s+(?:"[^"]*"|'[^']*'))?$/.exec(inner.trim())!;
    const path = target.replace(/^<(.*)>$/, "$1");
    if (!/[\s\\]/.test(path) && !DRIVE.test(path)) return all;
    if (!parseFileRef(path, true)) return all;
    const url = (localUrl(path) ?? path.replace(/\\/g, "/")).replace(/\s/g, "%20").replace(/\(/g, "%28").replace(/\)/g, "%29");
    return `${open}${url}${title})`;
  })).join("");
}

// isOutsidePath tells the paths that leave the folder of the thread.
export const isOutsidePath = (path: string) => /^(?:[A-Za-z]:)?\//.test(path) || /^(?:~|\.\.)\//.test(path);

// workspacePath is the path that the files panel opens: relative inside the
// folder of the thread, and absolute for any other file of the computer.
export function workspacePath(path: string, folder = ""): string {
  const root = folder.replace(/\\/g, "/").replace(/\/+$/, "");
  const p = path.replace(/\\/g, "/").replace(/^\.\//, "");
  // Windows does not tell upper from lower case.
  const fold = (s: string) => (DRIVE.test(s) ? s.toLowerCase() : s);
  return root && fold(p).startsWith(fold(`${root}/`)) ? p.slice(root.length + 1).replace(/^\/+/, "") : p;
}
