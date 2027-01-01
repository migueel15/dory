import { useEffect, useRef, useState } from "react";
import { AppWindow, Browser, ChatCircle, FilePdf, FileText, PencilSimple, X } from "@phosphor-icons/react";
import { Icon } from "../../components/icon";
import { api, type Attachment } from "../../api/client";
import { defaultUrlTransform, Md } from "../../components/markdown";
import { RefLink } from "../../components/refs";
import { events } from "../../lib/store";
import { TokenChip, tokenize } from "../composer/composer-tokens";
import type { TokenKind } from "../composer/token-text";
import type { ArtifactQuoteData } from "./artifact-quote";
import { splitMessageQuotes, type ArtifactRefData, type PdfRefData } from "./message-quotes";
import { showPanelTab } from "../thread/side-panel";
import { CodeRefChip } from "./code-ref";
import { ZONE_CROP_FILENAME, type ZoneQuoteData } from "./zone-quote";

// Objects of a sent message (quotes, files, skills, commands) show as chips.
export const keepToken = (url: string) => (url.startsWith("tok:") || url.startsWith("file://") ? url : defaultUrlTransform(url));
export const tokenLinks = {
  a: ({ href, children, node: _n, ...rest }: React.AnchorHTMLAttributes<HTMLAnchorElement> & { node?: unknown }) => {
    if (!href?.startsWith("tok:")) return <RefLink href={href} {...rest}>{children}</RefLink>;
    const [, kind, raw] = href.split(":");
    const value = decodeURIComponent(raw ?? "");
    if (kind === "quote") {
      const q = (() => { try { return JSON.parse(value) as { label: string; body: string }; } catch { return { label: value, body: value }; } })();
      return <TokenChip kind="quote" label={q.label} title={q.body} />;
    }
    const label = kind === "path" ? value.replace(/[/\\]+$/, "").split(/[/\\]/).pop() || value : value;
    return <TokenChip kind={kind as TokenKind} label={label} title={value} />;
  },
};

function ArtifactQuoteBlock({ data, threadId }: { data: ArtifactQuoteData; threadId?: string }) {
  const open = () => {
    if (!threadId) return;
    events.artifactOpened.emit({ thread: threadId, artifact: data.id });
  };
  return (
    <div className="min-w-0 overflow-hidden rounded-xl border border-slate-200/80 bg-white/75 dark:border-border dark:bg-surface/75">
      <button
        type="button"
        onClick={open}
        disabled={!threadId}
        title={data.title}
        className="flex w-full min-w-0 items-center gap-1.5 border-b border-slate-200/70 px-2.5 py-1.5 text-left text-xs font-medium text-slate-700 transition-colors enabled:cursor-pointer enabled:hover:bg-slate-50 dark:border-border/80 dark:text-text-secondary dark:enabled:hover:bg-raised/70"
      >
        <Icon icon={FileText} className="size-3.5 shrink-0 text-accent dark:text-accent-text" aria-hidden="true" />
        <span className="min-w-0 truncate">{data.title}</span>
      </button>
      <blockquote className="max-h-36 overflow-y-auto px-2.5 py-2">
        <div className="min-w-0 whitespace-pre-wrap break-words border-l-2 border-slate-300 pl-2.5 text-xs leading-relaxed text-slate-600 dark:border-border-strong dark:text-muted">
          {data.quote}
        </div>
      </blockquote>
    </div>
  );
}

function ZoneQuoteCard({ data, threadId, crop }: { data: ZoneQuoteData; threadId?: string; crop?: Attachment }) {
  const [open, setOpen] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (open && dialog.current && !dialog.current.open) dialog.current.showModal();
  }, [open]);
  const thumbUrl = threadId && crop ? api.attachmentUrl(threadId, crop.id) : undefined;
  const SourceIcon = data.source.toLowerCase() === "navegador" ? Browser : ChatCircle;
  return (
    <>
      <div className="flex min-w-0 items-center gap-2.5 overflow-hidden rounded-xl border border-slate-200/80 bg-white/75 p-2 dark:border-border dark:bg-surface/75">
        {thumbUrl ? (
          <button
            type="button"
            onClick={() => setOpen(true)}
            title={`Ampliar recorte de ${data.label}`}
            aria-label={`Ampliar recorte de ${data.label}`}
            className="shrink-0 cursor-zoom-in overflow-hidden rounded-lg border border-slate-200 bg-slate-100 dark:border-border dark:bg-raised"
          >
            <img src={thumbUrl} alt={data.label} className="h-12 w-16 object-cover" />
          </button>
        ) : (
          <div className="grid size-10 shrink-0 place-items-center rounded-lg bg-slate-100 text-slate-500 dark:bg-raised dark:text-muted">
            <Icon icon={SourceIcon} className="size-4" aria-hidden="true" />
          </div>
        )}
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5 text-xs font-medium text-slate-700 dark:text-text-secondary">
            <Icon icon={SourceIcon} className="size-3.5 shrink-0 text-accent dark:text-accent-text" aria-hidden="true" />
            <span className="truncate" title={data.label}>{data.label}</span>
          </div>
          {data.detail && (
            <div className="mt-0.5 truncate text-[11px] text-slate-500 dark:text-muted" title={data.detail}>
              {data.detail}
            </div>
          )}
        </div>
      </div>
      {open && thumbUrl && (
        <dialog
          ref={dialog}
          aria-label={data.label}
          onClose={() => setOpen(false)}
          onClick={(event) => { if (event.target === event.currentTarget) event.currentTarget.close(); }}
          className="m-auto max-h-[92dvh] max-w-[94vw] overflow-hidden rounded-xl border border-slate-200 bg-white text-slate-900 backdrop:bg-black/75 dark:border-border-strong dark:bg-surface dark:text-text"
        >
          <div className="flex items-center justify-between gap-4 px-3 py-2">
            <span className="min-w-0 truncate text-sm">{data.label}</span>
            <button type="button" aria-label="Cerrar imagen" onClick={() => dialog.current?.close()} className="grid size-7 shrink-0 place-items-center text-slate-400 dark:text-muted hover:text-slate-900 dark:hover:text-white">
              <Icon icon={X} className="size-4" />
            </button>
          </div>
          <img src={thumbUrl} alt={data.label} className="max-h-[82dvh] max-w-full object-contain" />
        </dialog>
      )}
    </>
  );
}

function PdfRefCard({ data, threadId }: { data: PdfRefData; threadId?: string }) {
  const open = () => {
    if (threadId) showPanelTab(threadId, "artifacts", { artifact: data.id, full: false, page: data.page });
    events.pdfGoto.emit({ thread: threadId, artifact: data.id, page: data.page });
  };
  return (
    <button
      type="button"
      onClick={open}
      title={data.visible ? `${data.title} · visibles ${data.visible}` : `${data.title} · página ${data.page}`}
      className="inline-flex max-w-full items-center gap-1.5 self-start rounded-lg border border-slate-200/80 bg-white/80 px-2.5 py-1 text-xs font-medium text-slate-700 transition hover:bg-white dark:border-border dark:bg-surface/80 dark:text-text-secondary dark:hover:bg-surface"
    >
      <Icon icon={FilePdf} className="size-3.5 shrink-0 text-danger-text" aria-hidden="true" />
      <span className="min-w-0 truncate">{data.title}</span>
      <span className="shrink-0 rounded bg-slate-100 px-1.5 py-0.5 text-[11px] tabular-nums text-slate-600 dark:bg-raised dark:text-muted">
        p. {data.page}
      </span>
    </button>
  );
}

function ArtifactRefCard({ data, threadId }: { data: ArtifactRefData; threadId?: string }) {
  const open = () => {
    if (threadId) showPanelTab(threadId, "artifacts", { artifact: data.id, full: false });
  };
  const icon =
    data.kind === "pdf" ? <Icon icon={FilePdf} className="size-3.5 shrink-0 text-danger-text" aria-hidden="true" />
      : data.kind === "app" ? <Icon icon={AppWindow} className="size-3.5 shrink-0 text-merged-text" aria-hidden="true" />
      : data.kind === "whiteboard" ? <Icon icon={PencilSimple} className="size-3.5 shrink-0 text-warning-text" aria-hidden="true" />
      : <Icon icon={FileText} className="size-3.5 shrink-0 text-slate-400 dark:text-muted" aria-hidden="true" />;
  return (
    <button
      type="button"
      onClick={open}
      title={data.detail ? `${data.title} · ${data.detail}` : data.title}
      className="inline-flex max-w-full items-center gap-1.5 self-start rounded-lg border border-slate-200/80 bg-white/80 px-2.5 py-1 text-xs font-medium text-slate-700 transition hover:bg-white dark:border-border dark:bg-surface/80 dark:text-text-secondary dark:hover:bg-surface"
    >
      {icon}
      <span className="min-w-0 truncate">{data.title}</span>
      {data.detail && (
        <span className="max-w-[16rem] shrink-0 truncate rounded bg-slate-100 px-1.5 py-0.5 text-[11px] text-slate-600 dark:bg-raised dark:text-muted">
          {data.detail}
        </span>
      )}
    </button>
  );
}

// MessageParts renders a user message, with its quotes as a bar on the left.
export function MessageParts({ text, threadId, attachments }: { text: string; threadId?: string; attachments?: Attachment[] }) {
  const zoneCrops = (attachments ?? []).filter((f) => f.name === ZONE_CROP_FILENAME);
  let zoneIdx = 0;
  return <>{splitMessageQuotes(text).map((part, index) => part.kind === "code" ? <CodeRefChip key={index} data={part.ref} /> : part.kind === "pdf" ? (
    <PdfRefCard key={index} data={part.ref} threadId={threadId} />
  ) : part.kind === "artifact-ref" ? (
    <ArtifactRefCard key={index} data={part.ref} threadId={threadId} />
  ) : part.kind === "artifact" ? (
    <ArtifactQuoteBlock key={index} data={part.ref} threadId={threadId} />
  ) : part.kind === "zone" ? (
    <ZoneQuoteCard key={index} data={part.ref} threadId={threadId} crop={zoneCrops[zoneIdx++]} />
  ) : part.kind === "quote" ? (
    <blockquote key={index} className="min-w-0 whitespace-pre-wrap break-words border-l-2 border-slate-300 pl-2.5 text-sm leading-relaxed text-slate-600 dark:border-border-strong dark:text-muted">
      {part.text}
    </blockquote>
  ) : (
    // Same size and line height as the answers.
    <div key={index} className="[&>div]:!text-[1rem] [&>div]:!leading-6 [&>div]:!text-inherit"><Md urlTransform={keepToken} components={tokenLinks}>{tokenize(part.text)}</Md></div>
  ))}</>;
}

