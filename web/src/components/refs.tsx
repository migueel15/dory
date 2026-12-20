import { Children, createContext, useContext, useState, type AnchorHTMLAttributes, type HTMLAttributes, type ImgHTMLAttributes, type ReactNode } from "react";
import { ArrowSquareOut, GitPullRequest, Globe, RadioButton } from "@phosphor-icons/react";
import { useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { api } from "../api/client";
import { qk } from "../api/queries/keys";
import { githubRefKey, parseGithubRef, type GithubRefItem } from "../lib/github-refs";
import { events } from "../lib/store";
import { storage, storageKeys } from "../lib/storage";
import { fileLabel, looksLikeFile } from "../lib/file-icons";
import { FileIcon } from "./file-icon";
import { parseModelId } from "./model-label";
import { ModelLogo } from "./model-logo";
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

// GithubRefsContext tells a conversation which repository `#N` belongs to and
// the issues and pull requests that are open, with their titles.
export type GithubRefs = { repo?: string; open: Map<string, GithubRefItem> };
export const GithubRefsContext = createContext<GithubRefs | undefined>(undefined);

export type RefKind = "issue" | "pull" | "github" | "file" | "web" | "pdf" | "model" | "command" | "skill" | "quote";

// References read as text with the real icon of what they name (file type,
// model logo, GitHub, web) and a soft tint, without a box.
const REF_INK: Record<RefKind, string> = {
  issue: "!text-green-700 dark:!text-green-400",
  pull: "!text-violet-700 dark:!text-violet-300",
  github: "!text-slate-900 dark:!text-text",
  file: "!text-sky-700 dark:!text-sky-300",
  web: "!text-blue-700 dark:!text-blue-300",
  pdf: "!text-slate-900 dark:!text-text",
  model: "!text-slate-900 dark:!text-text",
  command: "!text-amber-700 dark:!text-amber-300",
  skill: "!text-fuchsia-700 dark:!text-fuchsia-300",
  quote: "!text-slate-600 dark:!text-text-secondary",
};
const REF_HOVER = "cursor-pointer decoration-1 underline-offset-[0.2em] hover:!underline";

export const refCls = (kind: RefKind, clickable = true, extra = "") =>
  `font-medium !no-underline ${REF_INK[kind]} ${clickable ? REF_HOVER : ""} ${extra}`;

// RefIcon aligns any icon or logo with the text it precedes.
export const RefIcon = ({ children }: { children: ReactNode }) => (
  <span aria-hidden="true" className="mr-[0.25em] inline-block size-[1.05em] align-[-0.175em] [&>*]:!block [&>*]:!size-full [&_svg]:!size-full">{children}</span>
);

// GitHub's round mark, from Octicons (MIT): it reads at text size.
export const GithubMark = () => (
  <svg viewBox="0 0 16 16" fill="currentColor" className="text-slate-900 dark:text-white">
    <path d="M8 0c4.42 0 8 3.58 8 8a8.013 8.013 0 0 1-5.45 7.59c-.4.08-.55-.17-.55-.38 0-.27.01-1.13.01-2.2 0-.75-.25-1.23-.54-1.48 1.78-.2 3.65-.88 3.65-3.95 0-.88-.31-1.59-.82-2.15.08-.2.36-1.02-.08-2.12 0 0-.67-.22-2.2.82-.64-.18-1.32-.27-2-.27-.68 0-1.36.09-2 .27-1.53-1.03-2.2-.82-2.2-.82-.44 1.1-.16 1.92-.08 2.12-.51.56-.82 1.28-.82 2.15 0 3.06 1.86 3.75 3.64 3.95-.23.2-.44.55-.51 1.07-.46.21-1.61.55-2.33-.66-.15-.24-.6-.83-1.23-.82-.67.01-.27.38.01.53.34.19.73.9.82 1.13.16.45.68 1.31 2.69.94 0 .67.01 1.3.01 1.49 0 .21-.15.45-.55.38A7.995 7.995 0 0 1 0 8c0-4.42 3.58-8 8-8Z" />
  </svg>
);

// RefBody keeps the icon on the line of the first word, and lets long labels
// wrap. mark is a second icon: whether a GitHub link is an issue or a PR.
function RefBody({ icon, mark, children }: { icon: ReactNode; mark?: ReactNode; children?: ReactNode }) {
  const [first, ...rest] = Children.toArray(children);
  const lead = typeof first === "string" ? first.slice(0, 16).split(/\s/)[0] : undefined;
  return <>
    <span className="whitespace-nowrap"><RefIcon>{icon}</RefIcon>{mark && <RefIcon>{mark}</RefIcon>}{lead ?? first}</span>
    {lead !== undefined && (first as string).slice(lead.length)}{rest}
  </>;
}

export const GithubGlyph = ({ pull }: { pull: boolean }) => (pull ? <GitPullRequest weight="bold" /> : <RadioButton weight="bold" />);

type GithubTarget = { owner: string; repo: string; number: string };

// GithubRefLink opens an issue or pull request inside Dory.
function GithubRefLink({ kind, className, children, ...to }: GithubTarget & { kind: "pulls" | "issues"; className?: string; children?: ReactNode }) {
  const refs = useContext(GithubRefsContext);
  const full = `${to.owner}/${to.repo}`;
  const isPull = kind === "pulls";
  const title = refs?.open.get(githubRefKey(full, to.number))?.title;
  return (
    <Link to="/github/$owner/$repo/$kind/$number" params={{ ...to, kind }} data-ref=""
      title={`${isPull ? "Pull request" : "Issue"} #${to.number} · ${full}${title ? `\n${title}` : ""}`}
      className={refCls(isPull ? "pull" : "issue", true, className)}>
      <RefBody icon={<GithubMark />} mark={<GithubGlyph pull={isPull} />}>
        {children ?? `${refs?.repo?.toLowerCase() === full.toLowerCase() ? "" : to.repo}#${to.number}`}
      </RefBody>
    </Link>
  );
}

// GithubTextRef is a `#N` written in the text. Only the open ones are known to
// be an issue or a pull request; for the rest, the click finds out.
function GithubTextRef({ children, ...to }: GithubTarget & { children?: ReactNode }) {
  const refs = useContext(GithubRefsContext);
  const qc = useQueryClient();
  const navigate = useNavigate();
  const full = `${to.owner}/${to.repo}`;
  const known = refs?.open.get(githubRefKey(full, to.number));
  if (known) return <GithubRefLink {...to} kind={known.pull ? "pulls" : "issues"}>{children}</GithubRefLink>;
  const open = async () => {
    for (const kind of ["pulls", "issues"]) {
      const found = await qc.fetchQuery({
        queryKey: qk.githubDetail(full, kind, Number(to.number)), queryFn: () => api.githubDetail(full, kind, Number(to.number)), staleTime: 60_000, retry: false,
      }).then((d) => !!(d.pull ?? d.issue), () => false);
      if (found) { void navigate({ to: "/github/$owner/$repo/$kind/$number", params: { ...to, kind } }); return; }
    }
    window.open(`https://github.com/${full}/issues/${to.number}`, "_blank", "noreferrer");
  };
  return (
    <button type="button" data-ref="" onClick={() => void open()} title={`#${to.number} · ${full}`} className={refCls("github", true, "inline whitespace-nowrap")}>
      <RefIcon><GithubMark /></RefIcon>{children}
    </button>
  );
}

// A bare URL shows what it points to; a label written by the author stays.
const isBare = (children: ReactNode, href: string) => typeof children === "string" && (children === href || `http://${children}` === href || `https://${children}` === href);
const shortUrl = (href: string) => {
  const short = href.replace(/^https?:\/\/(www\.)?/i, "").replace(/\/$/, "");
  return short.length > 48 ? `${short.slice(0, 47)}…` : short;
};

// FileRefButton is a file reference: its type's icon, its name and its lines.
// The full path is in the tooltip.
export function FileRefButton({ file, children, onOpen }: { file: FileRef; children?: ReactNode; onOpen: (ref: FileRef) => void }) {
  const lines = file.line ? `:${file.line}${file.end && file.end !== file.line ? `-${file.end}` : ""}` : "";
  return (
    <button type="button" data-ref="" onClick={() => onOpen(file)} title={`Abrir ${file.path}${lines}`}
      className={refCls("file", true, "inline max-w-full overflow-x-clip text-ellipsis whitespace-nowrap text-left")}>
      <RefIcon><FileIcon path={file.path} /></RefIcon>{children ?? <>{fileLabel(file.path)}<span className="opacity-65">{lines}</span></>}
    </button>
  );
}

// RefLink renders Markdown links as references: GitHub PRs and issues go to
// Dory's page, file references open in the host view (files panel or diff), PDF
// pages jump the viewer, and web links open in the integrated or system browser
// according to the user's preference.
export function RefLink({ href, children, node: _n, onClick, className = "", ...rest }: AnchorHTMLAttributes<HTMLAnchorElement> & { node?: unknown }) {
  const openRef = useContext(FileRefContext);
  const openInBrowser = useContext(ThreadBrowserContext);
  const gh = githubRoute(href);
  if (gh && href) {
    const { kind, ...to } = gh;
    return <GithubRefLink {...to} kind={kind as "pulls" | "issues"} className={className}>{isBare(children, href) ? undefined : children}</GithubRefLink>;
  }
  const textRef = parseGithubRef(href);
  if (textRef) return <GithubTextRef {...textRef}>{children}</GithubTextRef>;
  if (href?.startsWith("#pdf-page-")) {
    const page = Number(href.slice("#pdf-page-".length));
    if (Number.isInteger(page) && page >= 1) {
      return (
        <button type="button" data-ref="" className={refCls("pdf", true, `inline whitespace-nowrap ${className}`)}
          onClick={() => events.pdfGoto.emit({ page })} title={`Ir a la página ${page} del PDF`}>
          <RefIcon><FileIcon path="a.pdf" /></RefIcon>{children}
        </button>
      );
    }
  }
  const file = openRef && href ? parseFileRef(href) : undefined;
  if (file && openRef) {
    // A label that only repeats the path is shortened like inline code.
    const label = typeof children === "string" ? parseFileRef(children) : undefined;
    const repeats = !!label && (file.path === label.path || file.path.endsWith(`/${label.path}`));
    return <FileRefButton file={repeats ? { ...file, line: file.line ?? label.line, end: file.end ?? label.end } : file} onOpen={openRef}>{repeats ? undefined : children}</FileRefButton>;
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
    const github = /^https?:\/\/(?:www\.|gist\.)?github\.com(?:[/?#]|$)/i.test(normalizedHref);
    return (
      <a href={normalizedHref} target="_blank" rel="noreferrer" onClick={handleClick} data-ref="" title={normalizedHref}
        className={refCls(github ? "github" : "web", true, `[overflow-wrap:anywhere] ${className}`)} {...rest}>
        <RefBody icon={github ? <GithubMark /> : <Globe />}>{isBare(children, normalizedHref) || children === href ? shortUrl(normalizedHref) : children}</RefBody>
      </a>
    );
  }
  return <a href={normalizedHref} target={rest.target} rel={rest.rel} onClick={handleClick} className={className} {...rest}>{children}</a>;
}

// RefCode turns inline code that names a model (`claude-opus-5-5`) or, when the
// view handles them, a file (`a/b.go:12`) into a reference.
export function RefCode({ children, className, node: _n, ...rest }: HTMLAttributes<HTMLElement> & { node?: unknown }) {
  const openRef = useContext(FileRefContext);
  const text = !className && typeof children === "string" && !children.includes("\n") ? children : "";
  const model = text ? parseModelId(text) : undefined;
  if (model) {
    return <span data-ref="" title={text} className={refCls("model", false, "whitespace-nowrap")}><RefIcon><ModelLogo driver={model.provider} model={model.id} compact /></RefIcon>{text}</span>;
  }
  const file = openRef && text ? parseFileRef(text) : undefined;
  if (file && openRef && looksLikeFile(file.path)) return <FileRefButton file={file} onOpen={openRef} />;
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
