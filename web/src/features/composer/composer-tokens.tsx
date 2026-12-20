import { useContext } from "react";
import { Cpu, FileText, GitPullRequest, Lightning, Quotes, Terminal, type Icon } from "@phosphor-icons/react";
import { ModelLogo } from "../../components/model-logo";
import { FileIcon } from "../../components/file-icon";
import { modelName, providerLabels } from "../../components/model-label";
import { FileRefButton, FileRefContext, GithubGlyph, GithubMark, githubRoute, parseFileRef, refCls, RefIcon, type RefKind } from "../../components/refs";
import { formatArtifactQuote } from "../chat/artifact-quote";
import { codeRefText } from "../chat/code-ref";
import { formatZoneQuote } from "../chat/zone-quote";
import type { DraftQuote } from "../chat/quote-selection";
import { GAP, gapOf, tokenRanges, type Token, type TokenKind, type TokenRange, type Tokens } from "./token-text";


// MODEL_TEXT reads provider/model (effort), as a mention is sent.
const MODEL_TEXT = /^([^/]+)\/(\S+)(?:\s*\((.+)\))?$/;

const looks: Record<TokenKind, { icon: Icon; kind: RefKind }> = {
  model: { icon: Cpu, kind: "model" },
  command: { icon: Terminal, kind: "command" },
  skill: { icon: Lightning, kind: "skill" },
  path: { icon: FileText, kind: "file" },
  ref: { icon: GitPullRequest, kind: "pull" },
  quote: { icon: Quotes, kind: "quote" },
};

// TokenIcon is the icon of what a token names: the model's logo, the file's type…
function TokenIcon({ kind, value }: { kind: TokenKind; value: string }) {
  if (kind === "model") return <ModelLogo driver={value} model={value} compact />;
  if (kind === "path") return <FileIcon path={value} />;
  const Glyph = looks[kind].icon;
  return <Glyph weight={kind === "skill" ? "fill" : "bold"} />;
}

// A quote goes to the agent as a Markdown block quote headed by its label, so
// the conversation can show the complete quote separately from the reply.
export const quoteLabel = (text: string, max = 32) => {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max).trimEnd()}…` : flat;
};
export const quoteBlock = (label: string, body: string) =>
  `\n\n> «${label}»\n${body.split("\n").map((l) => `> ${l}`).join("\n")}\n\n`;

export function formatDraftQuote(quote: DraftQuote): string {
  if (quote.code) return codeRefText({ ...quote.code, code: quote.text, comment: quote.reply });
  if (quote.zone) {
    return formatZoneQuote({
      source: quote.zone.source,
      label: quote.zone.label,
      detail: quote.zone.detail,
      rect: quote.zone.rect,
      reply: quote.reply,
    });
  }
  if (quote.artifact) {
    return formatArtifactQuote({
      id: quote.artifact.id,
      title: quote.artifact.title,
      quote: quote.text,
      reply: quote.reply,
      label: quoteLabel(quote.text),
    });
  }
  const block = quoteBlock(quoteLabel(quote.text).replaceAll("»", "›"), quote.text).trim();
  return quote.reply ? `${block}\n\n**Respuesta a la cita**\n\n${quote.reply}` : block;
}

// paintTokens renders composer text with each token as a reference. It keeps
// the exact characters at the same weight, with the icon over the token's gap,
// so the painted layer lines up glyph for glyph with the textarea above it.
export function paintTokens(text: string, tokens: Tokens, ranges: TokenRange[] = tokenRanges(text, tokens)) {
  const out: React.ReactNode[] = [];
  let last = 0;
  for (const r of ranges) {
    const t = tokens[r.text];
    const gap = r.text.startsWith(GAP) ? gapOf(t) : "";
    const pull = t.kind === "ref" && githubRoute(t.value)?.kind === "pulls";
    const icons = !gap ? [] : t.kind === "ref" ? [<GithubMark />, <GithubGlyph pull={pull} />] : [<TokenIcon kind={t.kind} value={t.value} />];
    out.push(text.slice(last, r.start));
    out.push(
      <span key={r.start} data-token-start={r.start} className={refCls(t.kind === "ref" && !pull ? "issue" : looks[t.kind].kind, false, "!font-normal")}>
        {icons.map((icon, i) => (
          <span key={i} className="relative">
            {GAP}
            <span className="absolute left-0 top-1/2 size-[1em] -translate-y-1/2 [&>*]:!block [&>*]:!size-full [&_svg]:!size-full">{icon}</span>
          </span>
        ))}
        {r.text.slice(gap.length)}
      </span>,
    );
    last = r.end;
  }
  out.push(text.slice(last));
  return out;
}

const modelDetail = (provider: string, id: string, effort?: string) =>
  `${providerLabels[provider] ?? provider} · ${id}${effort ? `\nRazonamiento: ${effort}` : ""}`;

// tokenDetail is everything a token stands for, shown when hovering it.
export function tokenDetail(t: Token): string {
  if (t.kind === "path") return t.value;
  if (t.kind === "model") {
    const m = MODEL_TEXT.exec((t.send ?? "").replace(/^@/, ""));
    return m ? modelDetail(m[1], m[2], m[3]) : t.value;
  }
  const gh = t.kind === "ref" ? githubRoute(t.value) : undefined;
  if (gh) return `${gh.kind === "pulls" ? "Pull request" : "Issue"} #${gh.number} · ${gh.owner}/${gh.repo}\n${t.title ?? ""}`.trim();
  return [t.send ?? t.value, t.title].filter(Boolean).join("\n");
}

// TokenChip shows a token in a sent message: icon and label, with its full
// reference on hover. Files open the files side panel when clickable.
export function TokenChip({ kind, label, title }: { kind: TokenKind; label: string; title?: string }) {
  const openRef = useContext(FileRefContext);
  const value = title || label;
  const file = kind === "path" && openRef ? parseFileRef(value) : undefined;
  if (file && openRef) return <FileRefButton file={file} onOpen={openRef} />;
  const model = kind === "model" ? MODEL_TEXT.exec(value) : null;
  return (
    <span data-ref="" title={model ? modelDetail(model[1], model[2], model[3]) : title} className={refCls(looks[kind].kind, false, "[overflow-wrap:anywhere]")}>
      <span className="whitespace-nowrap">
        <RefIcon><TokenIcon kind={kind} value={value} /></RefIcon>
        {model ? modelName(model[2]) : label.slice(0, 1)}
      </span>
      {!model && label.slice(1)}
    </span>
  );
}

const MODEL_PROVIDERS = "claude|codex|opencode|antigravity|openai|anthropic|gemini|deepseek|mistral|grok|qwen|meta|kimi|zhipu|minimax|copilot|cursor|ollama";
const MODEL_MENTION_RE = new RegExp(`(^|\\s)@((?:${MODEL_PROVIDERS})\\/[\\w.:/-]+(?:\\s*\\([^)\\n]+\\))?)(?=\\s|$|[.,;:])`, "gi");

// tokenize marks the objects of a sent message so Md shows them as chips:
// @models, @files, $skills and /commands.
export function tokenize(text: string): string {
  const link = (kind: TokenKind, value: string) => `[${kind}](tok:${kind}:${encodeURIComponent(value)})`;
  let t = text.replace(MODEL_MENTION_RE, (_, pre: string, m: string) => pre + link("model", m));
  t = t.replace(/(^|\s)@([^\s`]+[^\s`.,;:])(?=\s|$|[.,;:])/g, (_, pre: string, p: string) => pre + link("path", p));
  t = t.replace(/(^|\s)\$([\w:.-]+)(?=\s|$|[.,;:])/g, (_, pre: string, k: string) => pre + link("skill", k));
  t = t.replace(/^\/([\w:.-]+)(?=\s|$)/, (_, c: string) => link("command", c));
  // Claude Code runs a skill as /name anywhere in the message.
  t = t.replace(/(\s)\/([\w:.-]+)(?=\s|$)/g, (_, pre: string, k: string) => pre + link("skill", k));
  return t;
}
