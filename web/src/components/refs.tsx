import { CIIndicator, GitPullRequestClosed, GitPullRequestDraft } from "../features/github/ci";
import { consent, importImage, readImage, remoteImage } from "../lib/image-source";
import { Children, createContext, useContext, useEffect, useState, type AnchorHTMLAttributes, type HTMLAttributes, type ImgHTMLAttributes, type ReactNode } from "react";
import { Archive, ArrowsOutSimple, ChatCircleText, CheckCircle, Circle, CircleNotch, Copy, FileText, GitMerge, GitPullRequest, Globe, Kanban, RadioButton, WarningCircle, XCircle } from "@phosphor-icons/react";
import { Icon } from "./icon";
import { Link } from "@tanstack/react-router";
import { useGithubRef } from "../features/github/ref-state";
import { parseGithubRef, refStateLabel, refTone, type GithubRefItem, type GithubRefState, type RefTone } from "../lib/github-refs";
import { doryRefKindLabel, doryRefStatus, doryRefTitle, EMPTY_DORY_REFS, parseDoryRef, resolveDoryUuid, type DoryEntityRef, type DoryRefsIndex, type DoryRefTone } from "../lib/dory-refs";
import { useOpenConversation } from "../lib/side-chats";
import { events } from "../lib/store";
import { storage, storageKeys } from "../lib/storage";
import { fileLabel, looksLikeFile } from "../lib/file-icons";
import { FileIcon } from "./file-icon";
import { parseModelId } from "./model-label";
import { ModelLogo } from "./model-logo";
import { useFileMenu } from "./file-menu";
import { copyText } from "./ui";
import { ImageLightbox } from "./image-lightbox";
import { artifactKind, ArtifactIcon } from "./artifact-kind";

// GitHub pull requests and issues open inside Dory, which shows them.
const GH = /^https?:\/\/github\.com\/([\w.-]+)\/([\w.-]+)\/(pull|issues)\/(\d+)(?:[/?#].*)?$/;
export const githubRoute = (href = "") => {
  const m = GH.exec(href);
  return m ? { owner: m[1], repo: m[2], kind: m[3] === "pull" ? "pulls" : "issues", number: m[4] } : undefined;
};

import { formatFileHref, normalizeFileUrl, parseFileRef, type FileRef } from "../lib/file-refs";
export { formatFileHref, parseFileRef, type FileRef };

// FileRefContext, when a view provides it, makes file references clickable:
// the thread chat opens the files side panel, and the PR page opens its diff.
export const FileRefContext = createContext<((ref: FileRef) => void) | null>(null);

// ArtifactRefContext opens an artifact of Dory by its id.
export const ArtifactRefContext = createContext<((id: string) => void) | null>(null);

// ThreadBrowserContext opens external links in the thread's integrated browser
// when the user preference is set to "integrated" (default).
export const ThreadBrowserContext = createContext<((url: string) => void) | null>(null);

// GithubRefsContext tells a conversation which repository `#N` belongs to and
// the issues and pull requests that are open, with their titles.
export type GithubRefs = { repo?: string; open: Map<string, GithubRefItem> };
export const GithubRefsContext = createContext<GithubRefs | undefined>(undefined);

// RefChipContext renders inline references as rounded chips (used in sent user
// messages so they match the composer, while assistant replies stay inline text).
export const RefChipContext = createContext(false);

// DoryRefsContext carries the resolved metadata of dory:// references in chat.
export const DoryRefsContext = createContext<DoryRefsIndex | undefined>(undefined);

export type RefKind = RefTone | "file" | "web" | "pdf" | "model" | "command" | "skill" | "env" | "thread" | "task" | "artifact" | "quote";

// References read as text with the real icon of what they name (file type,
// model logo, GitHub, web, thread) and a soft tint, without a box. In the
// composer, tokens render as rounded chips using ring-1 (zero layout width) so
// the painted layer stays glyph-for-glyph aligned with the textarea above it.
const REF_INK: Record<RefKind, string> = {
  // Issues and pull requests take the color of their state.
  open: "!text-success-text",
  warning: "!text-warning-text",
  muted: "!text-slate-500 dark:!text-muted",
  alert: "!text-danger-text",
  done: "!text-merged-text",
  github: "!text-slate-900 dark:!text-text",
  file: "!text-ref-file",
  web: "!text-info-text",
  pdf: "!text-slate-900 dark:!text-text",
  model: "!text-slate-900 dark:!text-text",
  command: "!text-warning-text",
  skill: "!text-tint-fuchsia",
  env: "!text-tint-teal",
  thread: "!text-accent-text",
  task: "!text-accent-text",
  artifact: "!text-slate-900 dark:!text-text",
  quote: "!text-slate-600 dark:!text-text-secondary",
};
const REF_COMPOSER_CHIP: Record<RefKind, string> = {
  open: "bg-success-subtle ring-success-border",
  warning: "bg-warning-subtle ring-warning-border",
  muted: "bg-slate-500/10 ring-slate-400/25 dark:bg-muted/10 dark:ring-muted/25",
  alert: "bg-danger-subtle ring-danger-border",
  done: "bg-merged-subtle ring-merged-border",
  github: "bg-slate-900/[0.06] ring-slate-900/15 dark:bg-white/10 dark:ring-white/15",
  file: "bg-ref-file/10 ring-ref-file/25",
  web: "bg-info-subtle ring-info-border",
  pdf: "bg-slate-900/[0.06] ring-slate-900/15 dark:bg-white/10 dark:ring-white/15",
  model: "bg-slate-900/[0.06] ring-slate-900/15 dark:bg-white/10 dark:ring-white/15",
  command: "bg-warning-subtle ring-warning-border",
  skill: "bg-tint-fuchsia/10 ring-tint-fuchsia/25",
  env: "bg-tint-teal/10 ring-tint-teal/25",
  thread: "bg-accent-subtle ring-accent-border",
  task: "bg-accent-subtle ring-accent-border",
  artifact: "bg-slate-900/[0.06] ring-slate-900/15 dark:bg-white/10 dark:ring-white/15",
  quote: "bg-slate-500/10 ring-slate-400/25 dark:bg-muted/10 dark:ring-muted/25",
};
const REF_HOVER = "cursor-pointer decoration-1 underline-offset-[0.2em] hover:!underline";
export const REF_FOCUS = "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-mark";
const REF_COMPOSER_BASE = "rounded-full py-[0.06em] ring-1 [box-decoration-break:clone]";
const REF_SENT_CHIP_BASE = "rounded-full pl-[0.42em] pr-[0.28em] py-[0.08em] leading-[1.2] font-normal ring-1 [box-decoration-break:clone]";

export const refCls = (kind: RefKind, clickable = true, extra = "", chip: boolean | "composer" = false) =>
  `${chip === "composer" ? `${REF_COMPOSER_BASE} ${REF_COMPOSER_CHIP[kind]}` : chip ? `${REF_SENT_CHIP_BASE} ${REF_COMPOSER_CHIP[kind]}` : "ml-[0.15em] font-medium"} !no-underline ${REF_INK[kind]} ${clickable ? `${REF_HOVER} ${REF_FOCUS}` : ""} ${extra}`;

// REF_ICON_SIZE is the one size of these icons: messages, composer and menus.
export const REF_ICON_SIZE = "size-[0.77rem]";

// REF_ICON fits an icon or logo in its box, leaning on the word it names: a
// narrow one leaves its spare room on the left, away from that word.
export const REF_ICON = "[&>*]:!block [&>*]:!size-full [&_svg]:!size-full [&_img]:object-contain [&_img]:object-right";

// RefIcon centers any icon or logo on the capitals of the text it precedes, closer to it than
// the space before, so it reads as part of that word.
// tone lets a colored bubble, where the text is white, keep the color of a state.
export const RefIcon = ({ children, tone }: { children: ReactNode; tone?: RefTone }) => (
  <span aria-hidden="true" data-tone={tone} className={`mr-[0.22em] inline-block align-[calc(0.364em-0.385rem)] ${REF_ICON_SIZE} ${REF_ICON}`}>{children}</span>
);

// GitHub's round mark, from Octicons (MIT): it reads at text size.
export const GithubMark = () => (
  <svg viewBox="0 0 16 16" fill="currentColor" className="text-slate-900 dark:text-white">
    <path d="M8 0c4.42 0 8 3.58 8 8a8.013 8.013 0 0 1-5.45 7.59c-.4.08-.55-.17-.55-.38 0-.27.01-1.13.01-2.2 0-.75-.25-1.23-.54-1.48 1.78-.2 3.65-.88 3.65-3.95 0-.88-.31-1.59-.82-2.15.08-.2.36-1.02-.08-2.12 0 0-.67-.22-2.2.82-.64-.18-1.32-.27-2-.27-.68 0-1.36.09-2 .27-1.53-1.03-2.2-.82-2.2-.82-.44 1.1-.16 1.92-.08 2.12-.51.56-.82 1.28-.82 2.15 0 3.06 1.86 3.75 3.64 3.95-.23.2-.44.55-.51 1.07-.46.21-1.61.55-2.33-.66-.15-.24-.6-.83-1.23-.82-.67.01-.27.38.01.53.34.19.73.9.82 1.13.16.45.68 1.31 2.69.94 0 .67.01 1.3.01 1.49 0 .21-.15.45-.55.38A7.995 7.995 0 0 1 0 8c0-4.42 3.58-8 8-8Z" />
  </svg>
);

// RefBody keeps the icon on the line of the first word, and lets long labels
// wrap. mark is a second icon: whether a GitHub link is an issue or a PR.
function RefBody({ icon, mark, tone, children }: { icon: ReactNode; mark?: ReactNode; tone?: RefTone; children?: ReactNode }) {
  const [first, ...rest] = Children.toArray(children);
  const lead = typeof first === "string" ? first.slice(0, 16).split(/\s/)[0] : undefined;
  return <>
    <span className="whitespace-nowrap"><RefIcon>{icon}</RefIcon>{mark && <RefIcon tone={tone}>{mark}</RefIcon>}{lead ?? first}</span>
    {lead !== undefined && (first as string).slice(lead.length)}{rest}
  </>;
}

// GithubGlyph tells an issue from a pull request, and how it ended.
export function GithubGlyph({ pull, state }: { pull: boolean; state?: GithubRefState }) {
  const Glyph = pull
    ? (state === "merged" ? GitMerge : state === "draft" ? GitPullRequestDraft : state === "closed" ? GitPullRequestClosed : GitPullRequest)
    : state === "closed" ? CheckCircle : state === "not_planned" ? XCircle : RadioButton;
  return <Icon icon={Glyph} />;
}

type GithubTarget = { owner: string; repo: string; number: string };

// GithubRefLink opens an issue or pull request inside Dory.
function GithubRefLink({ kind, className, children, ...to }: GithubTarget & { kind: "pulls" | "issues"; className?: string; children?: ReactNode }) {
  const refs = useContext(GithubRefsContext);
  const asChip = useContext(RefChipContext);
  const full = `${to.owner}/${to.repo}`;
  const isPull = kind === "pulls";
  const info = useGithubRef(full, Number(to.number));
  const tone = refTone(isPull, info?.state);
  const label = refStateLabel(info?.state);
  return (
    <Link to="/github/$owner/$repo/$kind/$number" params={{ ...to, kind }} data-ref=""
      title={`${isPull ? "Pull request" : "Issue"} #${to.number}${label ? ` · ${label}` : ""} · ${full}${info?.title ? `\n${info.title}` : ""}`}
      className={refCls(tone, true, className, asChip)}>
      <RefBody icon={<GithubMark />} mark={<GithubGlyph pull={isPull} state={info?.state} />} tone={tone}>
        {children ?? `${refs?.repo?.toLowerCase() === full.toLowerCase() ? "" : to.repo}#${to.number}`}
      </RefBody>
      {isPull && <CIIndicator pull={info?.checks} className="ml-1" />}
    </Link>
  );
}

// GithubTextRef is a `#N` written in the text, which does not tell whether it is
// an issue or a pull request. Until Dory knows, it links to GitHub.
function GithubTextRef({ children, ...to }: GithubTarget & { children?: ReactNode }) {
  const asChip = useContext(RefChipContext);
  const full = `${to.owner}/${to.repo}`;
  const info = useGithubRef(full, Number(to.number));
  if (info) return <GithubRefLink {...to} kind={info.pull ? "pulls" : "issues"}>{children}</GithubRefLink>;
  return (
    <a href={`https://github.com/${full}/issues/${to.number}`} target="_blank" rel="noreferrer" data-ref="" title={`#${to.number} · ${full}`} className={refCls("github", true, "whitespace-nowrap", asChip)}>
      <RefIcon><GithubMark /></RefIcon>{children}
    </a>
  );
}

const REF_TONE_CLASS: Record<DoryRefTone, string> = {
  muted: "text-slate-500 dark:text-muted",
  success: "text-success-text",
  warning: "text-warning-text",
  danger: "text-danger-text",
  info: "text-info-text",
  accent: "text-accent-text",
};

// DoryRefChip renders a dory://thread|artifact|task link inline in prose.
// It keeps the text color and icon shape of references, adds an optional
// status glyph, and opens the entity in the side panel or its own view.
function DoryRefChip({ ref: target, label, className = "" }: { ref: DoryEntityRef; label?: ReactNode; className?: string }) {
  const refs = useContext(DoryRefsContext) ?? EMPTY_DORY_REFS;
  const asChip = useContext(RefChipContext);
  const openArtifact = useContext(ArtifactRefContext);
  const openConversation = useOpenConversation();
  const thread = target.kind === "thread" ? refs.threads.get(target.id) : undefined;
  const artifact = target.kind === "artifact" ? refs.artifacts.get(target.id) : undefined;
  const status = doryRefStatus(target, refs);
  const title = doryRefTitle(target, refs, typeof label === "string" ? label : undefined);
  const kindLabel = doryRefKindLabel(target.kind);
  const artifactDetail = target.kind === "artifact" ? ` · ${artifactKind(artifact?.kind).label}` : "";
  const detail = `${kindLabel}${artifactDetail}${status ? ` · ${status.label}` : ""}`;

  let icon: ReactNode;
  if (target.kind === "thread") icon = <Icon icon={ChatCircleText} />;
  else if (target.kind === "artifact") icon = <ArtifactIcon kind={artifact?.kind} className="size-full" />;
  else icon = <Icon icon={Kanban} />;

  let mark: ReactNode;
  if (status?.mark) {
    const tone = REF_TONE_CLASS[status.tone];
    if (status.label === "Archivado" || status.label === "Archivada") mark = <Icon icon={Archive} className={tone} />;
    else if (target.kind === "thread" && thread?.status === "working") mark = <Icon icon={CircleNotch} className={`animate-spin ${tone}`} />;
    else if (target.kind === "thread" && thread?.status === "waiting") mark = <Icon icon={WarningCircle} weight="fill" className={tone} />;
    else if (target.kind === "thread" && thread?.status === "error") mark = <Icon icon={XCircle} weight="fill" className={tone} />;
    else mark = <Icon icon={Circle} weight="fill" className={tone} />;
  }

  const titleAttr = `${detail}\n${title}`;
  const cls = refCls(target.kind, true, className, asChip);
  const body = <RefBody icon={icon} mark={mark}>{title}</RefBody>;

  if (target.kind === "thread") {
    if (thread?.side_of || thread?.parent_id) {
      const open = openConversation({ id: target.id, side_of: thread.side_of, parent_id: thread.parent_id });
      return <button type="button" data-ref="" title={titleAttr} className={`${cls} inline text-left`} {...open}>{body}</button>;
    }
    return <Link to="/threads/$threadId" params={{ threadId: target.id }} data-ref="" title={titleAttr} className={cls}>{body}</Link>;
  }
  if (target.kind === "artifact") {
    if (openArtifact) return <button type="button" data-ref="" title={titleAttr} className={`${cls} inline text-left`} onClick={() => openArtifact(target.id)}>{body}</button>;
    return <Link to="/artifacts/$id" params={{ id: target.id }} data-ref="" title={titleAttr} className={cls}>{body}</Link>;
  }
  return <Link to="/tasks" search={{ task: target.id } as never} data-ref="" title={titleAttr} className={cls}>{body}</Link>;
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
  const asChip = useContext(RefChipContext);
  const menu = useFileMenu();
  const lines = file.line ? `:${file.line}${file.end && file.end !== file.line ? `-${file.end}` : ""}` : "";
  return <>
    <button type="button" data-ref="" onClick={() => onOpen(file)} title={`Abrir ${file.path}${lines}`}
      {...menu.props(null, [
        { label: "Abrir", icon: <Icon icon={FileText} className="size-4" />, run: () => onOpen(file) },
        { label: "Copiar ruta", icon: <Icon icon={Copy} className="size-4" />, run: () => void copyText(file.path) },
      ])}
      className={refCls("file", true, "inline max-w-full overflow-x-clip text-ellipsis whitespace-nowrap text-left", asChip)}>
      <RefIcon><FileIcon path={file.path} /></RefIcon>{children ?? <>{fileLabel(file.path)}<span className="opacity-65">{lines}</span></>}
    </button>
    {menu.node}
  </>;
}

// RefLink renders Markdown links as references: GitHub PRs and issues go to
// Dory's page, file references open in the host view (files panel or diff), PDF
// pages jump the viewer, and web links open in the integrated or system browser
// according to the user's preference.
export function RefLink({ href, children, node: _n, onClick, className = "", ...rest }: AnchorHTMLAttributes<HTMLAnchorElement> & { node?: unknown }) {
  const openRef = useContext(FileRefContext);
  const openInBrowser = useContext(ThreadBrowserContext);
  const asChip = useContext(RefChipContext);
  const dory = parseDoryRef(href);
  if (dory) {
    if (dory.kind === "pull" || dory.kind === "issue") {
      return <GithubRefLink owner={dory.owner} repo={dory.repo} number={String(dory.number)} kind={dory.kind === "pull" ? "pulls" : "issues"} className={className}>
        {isBare(children, href ?? "") ? undefined : children}
      </GithubRefLink>;
    }
    return <DoryRefChip ref={dory} label={children} className={className} />;
  }
  if (href?.startsWith("dory://")) return <span className={className}>{children}</span>;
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
        <button type="button" data-ref="" className={refCls("pdf", true, `inline whitespace-nowrap ${className}`, asChip)}
          onClick={() => events.pdfGoto.emit({ page })} title={`Ir a la página ${page} del PDF`}>
          <RefIcon><FileIcon path="a.pdf" /></RefIcon>{children}
        </button>
      );
    }
  }
  const file = openRef && href ? parseFileRef(href) : undefined;
  if (file && openRef) {
    // A label that only repeats the path is shortened like inline code.
    const label = typeof children === "string" ? (parseFileRef(children) ?? parseFileRef(`file://${children}`)) : undefined;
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
        className={refCls(github ? "github" : "web", true, `[overflow-wrap:anywhere] ${className}`, asChip)} {...rest}>
        <RefBody icon={github ? <GithubMark /> : <Icon icon={Globe} />}>{isBare(children, normalizedHref) || children === href ? shortUrl(normalizedHref) : children}</RefBody>
      </a>
    );
  }
  return <a href={normalizedHref} target={rest.target} rel={rest.rel} onClick={handleClick} className={className} {...rest}>{children}</a>;
}

// RefCode turns inline code that names a model (`claude-opus-5-5`), a file
// (`a/b.go:12`) or a known Dory UUID into a reference. An unknown UUID stays
// code and never triggers a request.
export function RefCode({ children, className, node: _n, ...rest }: HTMLAttributes<HTMLElement> & { node?: unknown }) {
  const openRef = useContext(FileRefContext);
  const refs = useContext(DoryRefsContext);
  const asChip = useContext(RefChipContext);
  const text = !className && typeof children === "string" && !children.includes("\n") ? children : "";
  const model = text ? parseModelId(text) : undefined;
  if (model) {
    return <span data-ref="" title={text} className={refCls("model", false, "whitespace-nowrap", asChip)}><RefIcon><ModelLogo driver={model.provider} model={model.id} compact /></RefIcon>{text}</span>;
  }
  const file = openRef && text ? parseFileRef(text) : undefined;
  if (file && openRef && looksLikeFile(file.path)) return <FileRefButton file={file} onOpen={openRef} />;
  const known = text ? resolveDoryUuid(refs, text) : undefined;
  if (known) return <DoryRefChip ref={known} />;
  return <code className={className} {...rest}>{children}</code>;
}

export const ImageOrigin = createContext<{ thread?: string; document?: string }>({});

export function RefImg({ src, alt, onImport }: Pick<ImgHTMLAttributes<HTMLImageElement>, "src" | "alt"> & { onImport?: (src: string) => void }) {
  const { thread, document } = useContext(ImageOrigin);
  const url = typeof src === "string" ? src : "";
  return <ImageView key={JSON.stringify([thread, document, url])} src={url} alt={alt || "Imagen"} thread={thread} document={document} onImport={onImport} />;
}

function ImageView({ src, alt, thread, document, onImport }: {
  src: string; alt: string; thread?: string; document?: string; onImport?: (src: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const menu = useFileMenu();
  const [url, setUrl] = useState("");
  const [failed, setFailed] = useState(false);
  const [download, setDownload] = useState(false);
  const remote = remoteImage(src);
  useEffect(() => {
    const controller = new AbortController();
    let objectURL = "";
    void readImage(src, thread, document, download, controller.signal).then(async blob => {
      if (controller.signal.aborted) return;
      objectURL = URL.createObjectURL(blob);
      const image = new Image();
      image.src = objectURL;
      await image.decode();
      if (controller.signal.aborted) return;
      if (remoteImage(src) && onImport && download) {
        const ref = await importImage(blob);
        if (!controller.signal.aborted) onImport(ref);
      } else setUrl(objectURL);
    }).catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => { controller.abort(); if (objectURL) URL.revokeObjectURL(objectURL); };
  }, [src, thread, document, download, onImport]);
  if (!url) return failed && remote && !download ?
    <button type="button" className="text-sm underline" onClick={async e => {
      e.preventDefault(); e.stopPropagation();
      if (await consent(remote.host)) { setFailed(false); setDownload(true); }
    }}>Descargar imagen de {remote.host} · {alt}</button> :
    <span title={failed ? "Imagen no disponible" : "Cargando imagen"}>{alt}{failed && " (no disponible)"}</span>;
  return <>
    {remote && onImport && <button type="button" className="text-sm underline" onClick={e => {
      e.preventDefault(); e.stopPropagation();
      void readImage(src).then(importImage).then(onImport).catch(() => { setUrl(""); setFailed(true); });
    }}>Guardar imagen de {remote.host} en el artefacto</button>}
    <button type="button" onClick={e => { e.preventDefault(); e.stopPropagation(); setOpen(true); }}
      {...menu.props({ url, name: alt, image: true }, [{ label: "Ampliar", icon: <Icon icon={ArrowsOutSimple} className="size-4" />, run: () => setOpen(true) }])}
      aria-label={`Ampliar ${alt}`} className="inline-block max-w-full cursor-zoom-in bg-transparent p-0">
      <img src={url} alt={alt} className="max-h-[32rem] max-w-full rounded-lg border border-slate-200 dark:border-border" />
    </button>
    <ImageLightbox open={open} onClose={() => setOpen(false)} src={url} title={alt} name={alt} />
    {menu.node}
  </>;
}
