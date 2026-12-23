// A file reference: path, path:12, path:12-20, path#L12 or path#L12-L20, a
// file:// URL, or a GitHub blob link to a file. The path needs a folder or an extension.
export type FileRef = { path: string; line?: number; end?: number };

const BLOB = /^https?:\/\/github\.com\/[\w.-]+\/[\w.-]+\/blob\/[^/]+\/(.+)$/;
const REF = /^(?:\.\/)?((?:(?:[A-Za-z]:)?\/)?[\w@.-]+(?:\/[\w@.-]+)*\.[A-Za-z]\w*|(?:(?:[A-Za-z]:)?\/)?[\w@.-]+(?:\/[\w@.-]+)+)(?:(?::|#L)(\d+)(?:-L?(\d+)|:\d+)?)?$/;
const LINE_SUFFIX = /(?:(?::|#L)(\d+)(?:-L?(\d+)|:\d+)?)$/;
const CONTROL_CHARS = /[\x00-\x1f\r\n]/;
const RAW_URL_INVALID = /[\x00-\x1f?#\r\n]/;

const hasFolderOrExtension = (path: string) => {
  if (!path || path.endsWith("/")) return false;
  const body = path.replace(/^(?:[A-Za-z]:)?\//, "");
  if (!body) return false;
  const slash = body.lastIndexOf("/");
  const base = slash >= 0 ? body.slice(slash + 1) : body;
  if (!base || base === "." || base === "..") return false;
  if (slash >= 0) return true;
  return /\.[A-Za-z0-9]+$/.test(base);
};

const splitLineSuffix = (text: string): { path: string; line?: number; end?: number } => {
  const m = LINE_SUFFIX.exec(text);
  if (!m) return { path: text };
  const path = text.slice(0, m.index);
  const line = Number(m[1]);
  return { path, line, end: m[2] ? Number(m[2]) : line };
};

export const normalizeFileUrl = (url: string) =>
  url.replace(/\\/g, "/").replace(/^file:\/\/([A-Za-z]:\/)/, "file:///$1");

export const formatFileHref = (path: string, line?: string) => {
  const normalized = path.replace(/\\/g, "/");
  const encoded = encodeURI(normalized)
    .replace(/#/g, "%23")
    .replace(/\?/g, "%3F")
    .replace(/\(/g, "%28")
    .replace(/\)/g, "%29");
  const ref = line ? `${encoded}:${line}` : encoded;
  return /^[A-Za-z]:\//.test(normalized) ? `file:///${ref}` : `file://${ref}`;
};

export const parseFileRef = (raw: string): FileRef | undefined => {
  const trimmed = raw.trim().replace(BLOB, "$1").replace(/\\/g, "/");
  if (!trimmed) return undefined;

  if (/^file:\/\//i.test(trimmed)) {
    const stripped = trimmed
      .replace(/^file:\/\/localhost\//i, "file:///")
      .replace(/^file:\/\/\/?([A-Za-z]:\/)/i, "$1")
      .replace(/^file:\/\//i, "");
    const { path: rawPath, line, end } = splitLineSuffix(stripped);
    if (RAW_URL_INVALID.test(rawPath)) return undefined;
    let path = rawPath;
    try {
      path = decodeURIComponent(rawPath);
    } catch {
      /* keep raw */
    }
    if (!CONTROL_CHARS.test(path) && hasFolderOrExtension(path)) {
      return { path, line, end };
    }
    return undefined;
  }

  // Reject other URI schemes (http:, mailto:, data:, etc.) and protocol-relative URLs.
  if (trimmed.startsWith("//")) return undefined;
  if (/^[a-z][a-z0-9+.-]*:/i.test(trimmed) && !/^[A-Za-z]:\//.test(trimmed)) {
    return undefined;
  }

  const m = REF.exec(trimmed);
  if (m) {
    const line = m[2] ? Number(m[2]) : undefined;
    return { path: m[1], line, end: m[3] ? Number(m[3]) : line };
  }

  // Handle percent-encoded links (e.g. Carpeta%20Uno/archivo.md) without matching
  // arbitrary inline code or slash commands containing literal spaces.
  if (/\s/.test(trimmed) || !/%[0-9A-Fa-f]{2}/.test(trimmed)) {
    return undefined;
  }

  const { path: rawPath, line, end } = splitLineSuffix(trimmed);
  if (RAW_URL_INVALID.test(rawPath)) return undefined;
  let decoded = rawPath;
  try {
    decoded = decodeURIComponent(rawPath);
  } catch {
    return undefined;
  }
  const path = decoded.replace(/^\.\//, "");
  if (CONTROL_CHARS.test(path) || /[`"'|<>]/.test(path)) {
    return undefined;
  }
  if (!hasFolderOrExtension(path)) {
    return undefined;
  }
  return { path, line, end };
};
