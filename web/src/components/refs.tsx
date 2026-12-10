import { createContext, useContext, useState, type AnchorHTMLAttributes, type HTMLAttributes, type ImgHTMLAttributes } from "react";
import { ArrowSquareOut } from "@phosphor-icons/react";
import { Link } from "@tanstack/react-router";
import { events } from "../lib/store";
import { storage, storageKeys } from "../lib/storage";
import { VisualLightbox } from "./visual-lightbox";

// GitHub pull requests and issues open inside Dory, which shows them.
const GH = /^https?:\/\/github\.com\/([\w.-]+)\/([\w.-]+)\/(pull|issues)\/(\d+)(?:[/?#].*)?$/;
export const githubRoute = (href = "") => {
  const m = GH.exec(href);
  return m ? { owner: m[1], repo: m[2], kind: m[3] === "pull" ? "pulls" : "issues", number: m[4] } : undefined;
};

// A file reference: path, path:12, path:12-20, path#L12 or path#L12-L20, or a
// GitHub blob link to a file. The path needs a folder or an extension.
export type FileRef = { path: string; line?: number; end?: number };
const BLOB = /^https?:\/\/github\.com\/[\w.-]+\/[\w.-]+\/blob\/[^/]+\/(.+)$/;
const REF = /^(?:\.\/)?((?:[A-Za-z]:\/)?[\w@.-]+(?:\/[\w@.-]+)*\.[A-Za-z]\w*|(?:[A-Za-z]:\/)?[\w@.-]+(?:\/[\w@.-]+)+)(?:(?::|#L)(\d+)(?:-L?(\d+))?)?$/;
const normalizeFileUrl = (url: string) =>
  url.replace(/\\/g, "/").replace(/^file:\/\/([A-Za-z]:\/)/, "file:///$1");
export const parseFileRef = (raw: string): FileRef | undefined => {
  const text = raw.trim().replace(BLOB, "$1").replace(/\\/g, "/");
  if (/^[a-z]+:\/\//i.test(text)) return undefined;
  const m = REF.exec(text);
  if (!m) return undefined;
  const line = m[2] ? Number(m[2]) : undefined;
  return { path: m[1], line, end: m[3] ? Number(m[3]) : line };
};

// FileRefContext, when a view provides it, makes file references clickable:
// the pull request page opens its diff on that line.
export const FileRefContext = createContext<((ref: FileRef) => void) | null>(null);

// ThreadBrowserContext opens external links in the thread's integrated browser
// when the user preference is set to "integrated" (default).
export const ThreadBrowserContext = createContext<((url: string) => void) | null>(null);

const refCls = "cursor-pointer text-blue-700 underline decoration-current/30 underline-offset-2 hover:decoration-current dark:text-accent-text";

// RefLink renders Markdown links: GitHub PRs and issues go to Dory's page,
// file references to the host view, the rest open in the integrated or system
// browser according to the user's preference.
export function RefLink({ href, children, node: _n, onClick, ...rest }: AnchorHTMLAttributes<HTMLAnchorElement> & { node?: unknown }) {
  const openRef = useContext(FileRefContext);
  const openInBrowser = useContext(ThreadBrowserContext);
  const gh = githubRoute(href);
  if (gh) return <Link to="/github/$owner/$repo/$kind/$number" params={gh} className={rest.className}>{children}</Link>;
  if (href?.startsWith("#pdf-page-")) {
    const page = Number(href.slice("#pdf-page-".length));
    if (Number.isInteger(page) && page >= 1) {
      return (
        <button
          type="button"
          className={refCls}
          onClick={() => events.pdfGoto.emit({ page })}
          title={`Ir a la página ${page} del PDF`}
        >
          {children}
        </button>
      );
    }
  }
  const file = openRef && href ? parseFileRef(href) : undefined;
  if (file && openRef) return <button type="button" className={refCls} onClick={() => openRef(file)} title={`Abrir ${file.path}${file.line ? `:${file.line}` : ""} en el diff`}>{children}</button>;
  const normalizedHref = href?.startsWith("file://") ? normalizeFileUrl(href) : href;
  const isExternal = !!normalizedHref && /^https?:\/\//i.test(normalizedHref);
  const handleClick: AnchorHTMLAttributes<HTMLAnchorElement>["onClick"] = (e) => {
    onClick?.(e);
    if (e.defaultPrevented || !isExternal || !openInBrowser) return;
    if (e.shiftKey || e.altKey || e.button !== 0) return;
    const pref = storage.get(storageKeys.linkOpenTarget) || "integrated";
    const invert = e.ctrlKey || e.metaKey;
    const useIntegrated = invert ? pref !== "integrated" : pref === "integrated";
    if (useIntegrated) {
      e.preventDefault();
      openInBrowser(normalizedHref);
    }
  };
  return <a href={normalizedHref} target={isExternal ? "_blank" : rest.target} rel={isExternal ? "noreferrer" : rest.rel} onClick={handleClick} {...rest}>{children}</a>;
}

// RefCode makes inline code that names a file (`a/b.go:12`) clickable when the
// view handles file references.
export function RefCode({ children, className, node: _n, ...rest }: HTMLAttributes<HTMLElement> & { node?: unknown }) {
  const openRef = useContext(FileRefContext);
  const text = typeof children === "string" ? children : "";
  const file = openRef && !className && text && !text.includes("\n") ? parseFileRef(text) : undefined;
  if (file && openRef) return <button type="button" onClick={() => openRef(file)} title="Abrir en el diff" className={`${refCls} font-mono text-[0.9em]`}><code {...rest}>{children}</code></button>;
  return <code className={className} {...rest}>{children}</code>;
}

// RefImg renders Markdown images clickable to open a centered zoomable lightbox.
export function RefImg({ src, alt, node: _n, ...rest }: ImgHTMLAttributes<HTMLImageElement> & { node?: unknown }) {
  const url = typeof src === "string" ? src : "";
  const [open, setOpen] = useState(false);
  const label = alt || "Imagen";
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-label={`Ampliar ${label}`}
        title="Haz clic para ampliar"
        className="inline-block max-w-full cursor-zoom-in bg-transparent p-0"
      >
        <img src={url} alt={alt ?? ""} loading="lazy" {...rest} className="max-h-[32rem] max-w-full rounded-lg border border-slate-200 dark:border-border" />
      </button>
      <VisualLightbox
        open={open}
        onClose={() => setOpen(false)}
        title={alt || undefined}
        actions={
          url ? (
            <a
              href={url}
              target="_blank"
              rel="noreferrer"
              aria-label="Abrir en nueva pestaña"
              title="Abrir en nueva pestaña"
              className="grid size-7 place-items-center rounded-md text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-900 dark:text-text-secondary dark:hover:bg-raised dark:hover:text-white"
            >
              <ArrowSquareOut className="size-4" />
            </a>
          ) : undefined
        }
      >
        <img
          src={url}
          alt={alt ?? ""}
          draggable={false}
          className="max-h-[78dvh] max-w-[86vw] object-contain"
        />
      </VisualLightbox>
    </>
  );
}
