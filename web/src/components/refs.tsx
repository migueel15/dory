import { createContext, useContext, useState, type AnchorHTMLAttributes, type HTMLAttributes, type ImgHTMLAttributes } from "react";
import { ArrowSquareOut, FileCode, FilePdf, GitPullRequest, Globe, RadioButton } from "@phosphor-icons/react";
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

// A file reference: path, path:12, path:12-20, path#L12 or path#L12-L20, a
// file:// URL, or a GitHub blob link to a file. The path needs a folder or an extension.
export type FileRef = { path: string; line?: number; end?: number };
const BLOB = /^https?:\/\/github\.com\/[\w.-]+\/[\w.-]+\/blob\/[^/]+\/(.+)$/;
const REF = /^(?:\.\/)?((?:(?:[A-Za-z]:)?\/)?[\w@.-]+(?:\/[\w@.-]+)*\.[A-Za-z]\w*|(?:(?:[A-Za-z]:)?\/)?[\w@.-]+(?:\/[\w@.-]+)+)(?:(?::|#L)(\d+)(?:-L?(\d+))?)?$/;
const normalizeFileUrl = (url: string) =>
  url.replace(/\\/g, "/").replace(/^file:\/\/([A-Za-z]:\/)/, "file:///$1");
export const parseFileRef = (raw: string): FileRef | undefined => {
  let text = raw.trim().replace(BLOB, "$1").replace(/\\/g, "/");
  if (/^file:\/\//i.test(text)) {
    text = text.replace(/^file:\/\/\/([A-Za-z]:\/)/i, "$1").replace(/^file:\/\//i, "");
    try { text = decodeURIComponent(text); } catch { /* keep raw */ }
  } else if (/^[a-z]+:\/\//i.test(text)) {
    return undefined;
  }
  const m = REF.exec(text);
  if (!m) return undefined;
  const line = m[2] ? Number(m[2]) : undefined;
  return { path: m[1], line, end: m[3] ? Number(m[3]) : line };
};

// FileRefContext, when a view provides it, makes file references clickable:
// the thread chat opens the files side panel, and the PR page opens its diff.
export const FileRefContext = createContext<((ref: FileRef) => void) | null>(null);

// ThreadBrowserContext opens external links in the thread's integrated browser
// when the user preference is set to "integrated" (default).
export const ThreadBrowserContext = createContext<((url: string) => void) | null>(null);

export type RefChipKind = "issue" | "pull" | "file" | "web" | "pdf" | "model" | "command" | "skill" | "quote";

export const refChipBase =
  "inline-flex max-w-full items-center gap-1 rounded-md border px-1.5 py-[0.0625rem] align-baseline text-[0.8125em] font-medium leading-[1.3] !no-underline transition-colors cursor-pointer";

export const REF_TONES: Record<RefChipKind, string> = {
  issue: "border-emerald-200/80 bg-emerald-50/90 !text-emerald-700 hover:bg-emerald-100/90 dark:border-emerald-800/60 dark:bg-emerald-950/50 dark:!text-emerald-300 dark:hover:bg-emerald-900/60",
  pull: "border-violet-200/80 bg-violet-50/90 !text-violet-700 hover:bg-violet-100/90 dark:border-violet-800/60 dark:bg-violet-950/50 dark:!text-violet-300 dark:hover:bg-violet-900/60",
  file: "border-sky-200/80 bg-sky-50/90 !text-sky-700 hover:bg-sky-100/90 dark:border-sky-800/60 dark:bg-sky-950/50 dark:!text-sky-300 dark:hover:bg-sky-900/60",
  web: "border-indigo-200/80 bg-indigo-50/90 !text-indigo-700 hover:bg-indigo-100/90 dark:border-indigo-800/60 dark:bg-indigo-950/50 dark:!text-indigo-300 dark:hover:bg-indigo-900/60",
  pdf: "border-rose-200/80 bg-rose-50/90 !text-rose-700 hover:bg-rose-100/90 dark:border-rose-800/60 dark:bg-rose-950/50 dark:!text-rose-300 dark:hover:bg-rose-900/60",
  model: "border-cyan-200/80 bg-cyan-50/90 !text-cyan-800 hover:bg-cyan-100/90 dark:border-cyan-800/60 dark:bg-cyan-950/50 dark:!text-cyan-300 dark:hover:bg-cyan-900/60",
  command: "border-amber-200/80 bg-amber-50/90 !text-amber-700 hover:bg-amber-100/90 dark:border-amber-800/60 dark:bg-amber-950/50 dark:!text-amber-300 dark:hover:bg-amber-900/60",
  skill: "border-purple-200/80 bg-purple-50/90 !text-purple-700 hover:bg-purple-100/90 dark:border-purple-800/60 dark:bg-purple-950/50 dark:!text-purple-300 dark:hover:bg-purple-900/60",
  quote: "border-slate-200/80 bg-slate-100/90 !text-slate-700 hover:bg-slate-200/70 dark:border-border dark:bg-raised dark:!text-text-secondary dark:hover:bg-raised/80",
};

export const refChipCls = (kind: RefChipKind, extra?: string) =>
  `${refChipBase} ${REF_TONES[kind]}${extra ? ` ${extra}` : ""}`;

// RefLink renders Markdown links as distinctive inline chips: GitHub PRs and
// issues go to Dory's page, file references open in the host view (files panel
// or diff), PDF pages jump the viewer, and web links open in the integrated or
// system browser according to the user's preference.
export function RefLink({ href, children, node: _n, onClick, className, ...rest }: AnchorHTMLAttributes<HTMLAnchorElement> & { node?: unknown }) {
  const openRef = useContext(FileRefContext);
  const openInBrowser = useContext(ThreadBrowserContext);
  const gh = githubRoute(href);
  if (gh) {
    const isPull = gh.kind === "pulls";
    const Glyph = isPull ? GitPullRequest : RadioButton;
    return (
      <Link
        to="/github/$owner/$repo/$kind/$number"
        params={gh}
        data-ref-chip=""
        title={`${isPull ? "Pull Request" : "Issue"} #${gh.number} · ${gh.owner}/${gh.repo}`}
        className={refChipCls(isPull ? "pull" : "issue", className)}
      >
        <Glyph weight="bold" aria-hidden="true" className="size-3.5 shrink-0" />
        <span className="truncate">{children}</span>
      </Link>
    );
  }
  if (href?.startsWith("#pdf-page-")) {
    const page = Number(href.slice("#pdf-page-".length));
    if (Number.isInteger(page) && page >= 1) {
      return (
        <button
          type="button"
          data-ref-chip=""
          className={refChipCls("pdf", className)}
          onClick={() => events.pdfGoto.emit({ page })}
          title={`Ir a la página ${page} del PDF`}
        >
          <FilePdf weight="bold" aria-hidden="true" className="size-3.5 shrink-0" />
          <span className="truncate">{children}</span>
        </button>
      );
    }
  }
  const file = openRef && href ? parseFileRef(href) : undefined;
  if (file && openRef) {
    return (
      <button
        type="button"
        data-ref-chip=""
        className={refChipCls("file", `font-mono ${className ?? ""}`)}
        onClick={() => openRef(file)}
        title={`Abrir ${file.path}${file.line ? `:${file.line}` : ""}`}
      >
        <FileCode weight="bold" aria-hidden="true" className="size-3.5 shrink-0" />
        <span className="truncate">{children}</span>
      </button>
    );
  }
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
  if (isExternal) {
    return (
      <a
        href={normalizedHref}
        target="_blank"
        rel="noreferrer"
        onClick={handleClick}
        data-ref-chip=""
        title={normalizedHref}
        className={refChipCls("web", className)}
        {...rest}
      >
        <Globe weight="bold" aria-hidden="true" className="size-3.5 shrink-0" />
        <span className="truncate">{children}</span>
      </a>
    );
  }
  return <a href={normalizedHref} target={rest.target} rel={rest.rel} onClick={handleClick} className={className} {...rest}>{children}</a>;
}

// RefCode makes inline code that names a file (`a/b.go:12`) clickable as a file
// chip when the view handles file references.
export function RefCode({ children, className, node: _n, ...rest }: HTMLAttributes<HTMLElement> & { node?: unknown }) {
  const openRef = useContext(FileRefContext);
  const text = typeof children === "string" ? children : "";
  const file = openRef && !className && text && !text.includes("\n") ? parseFileRef(text) : undefined;
  if (file && openRef) {
    return (
      <button
        type="button"
        data-ref-chip=""
        onClick={() => openRef(file)}
        title={`Abrir ${file.path}${file.line ? `:${file.line}` : ""}`}
        className={refChipCls("file", "font-mono")}
      >
        <FileCode weight="bold" aria-hidden="true" className="size-3.5 shrink-0" />
        <code className="!bg-transparent !p-0 !text-inherit" {...rest}>{children}</code>
      </button>
    );
  }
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
