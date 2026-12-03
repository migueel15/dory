import { FileText } from "@phosphor-icons/react";
import { defaultUrlTransform, Md } from "../../components/markdown";
import { events } from "../../lib/store";
import { TokenChip, tokenize, type TokenKind } from "../composer/composer-tokens";
import type { ArtifactQuoteData } from "./artifact-quote";
import { splitMessageQuotes } from "./message-quotes";
import { CodeRefChip } from "./code-ref";

// Objects of a sent message (quotes, files, skills, commands) show as chips.
export const keepToken = (url: string) => (url.startsWith("tok:") || url.startsWith("file://") ? url : defaultUrlTransform(url));
export const tokenLinks = {
  a: ({ href, children, node: _n, ...rest }: React.AnchorHTMLAttributes<HTMLAnchorElement> & { node?: unknown }) => {
    if (!href?.startsWith("tok:")) return <a href={href} target="_blank" rel="noreferrer" {...rest}>{children}</a>;
    const [, kind, raw] = href.split(":");
    const value = decodeURIComponent(raw ?? "");
    if (kind === "quote") {
      const q = (() => { try { return JSON.parse(value) as { label: string; body: string }; } catch { return { label: value, body: value }; } })();
      return <TokenChip kind="quote" label={q.label} title={q.body} />;
    }
    const label = kind === "path" ? value.replace(/\/+$/, "").split("/").pop() || value : value;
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
        <FileText className="size-3.5 shrink-0 text-accent dark:text-accent-text" aria-hidden="true" />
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

// MessageParts renders a user message, with its quotes as a bar on the left.
export function MessageParts({ text, threadId }: { text: string; threadId?: string }) {
  return <>{splitMessageQuotes(text).map((part, index) => part.kind === "code" ? <CodeRefChip key={index} data={part.ref} /> : part.kind === "artifact" ? (
    <ArtifactQuoteBlock key={index} data={part.ref} threadId={threadId} />
  ) : part.kind === "quote" ? (
    <blockquote key={index} className="min-w-0 whitespace-pre-wrap break-words border-l-2 border-slate-300 pl-2.5 text-sm leading-relaxed text-slate-600 dark:border-border-strong dark:text-muted">
      {part.text}
    </blockquote>
  ) : (
    // Same size and line height as the answers.
    <div key={index} className="[&>div]:!text-[1rem] [&>div]:!leading-[1.7]"><Md urlTransform={keepToken} components={tokenLinks}>{tokenize(part.text)}</Md></div>
  ))}</>;
}

