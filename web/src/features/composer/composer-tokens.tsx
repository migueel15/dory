import { useContext } from "react";
import { Cpu, FileText, GitPullRequest, Lightning, Quotes, Terminal, type Icon } from "@phosphor-icons/react";
import { ModelLogo } from "../../components/model-logo";
import { FileIcon } from "../../components/file-icon";
import { modelName } from "../../components/model-label";
import { FileRefButton, FileRefContext, parseFileRef, refCls, RefIcon, type RefKind } from "../../components/refs";
import { formatArtifactQuote } from "../chat/artifact-quote";
import { codeRefText } from "../chat/code-ref";
import { formatZoneQuote } from "../chat/zone-quote";
import type { DraftQuote } from "../chat/quote-selection";

// Composer tokens: a /command, $skill, @file, @model or #pull request picked
// from the menu. In the draft they are plain characters (what the harness
// receives); the UI always shows them as one object, and they delete as a whole.
export type TokenKind = "command" | "skill" | "path" | "ref" | "quote" | "model";
export type Token = { kind: TokenKind; value: string; title?: string; effort?: string };
export type Tokens = Record<string, Token>; // keyed by the exact text in the composer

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

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// The token set is replaced (never mutated) on each change, so its identity
// caches the compiled matcher. The RegExp is reused across calls because
// matchAll clones it, leaving this lastIndex untouched.
const matchers = new WeakMap<Tokens, RegExp | null>();
function tokenMatcher(tokens: Tokens): RegExp | null {
  const cached = matchers.get(tokens);
  if (cached !== undefined) return cached;
  const keys = Object.keys(tokens).sort((a, b) => b.length - a.length);
  const re = keys.length ? new RegExp(`(^|\\s)(${keys.map(escape).join("|")})(?=\\s|$)`, "g") : null;
  matchers.set(tokens, re);
  return re;
}

// tokenRanges finds where the known tokens sit in text: each must stand alone
// (start of text or after a space, and followed by a space or the end).
export function tokenRanges(text: string, tokens: Tokens): { start: number; end: number; text: string }[] {
  const re = tokenMatcher(tokens);
  if (!re) return [];
  const out: { start: number; end: number; text: string }[] = [];
  for (const m of text.matchAll(re)) {
    const start = (m.index ?? 0) + m[1].length;
    out.push({ start, end: start + m[2].length, text: m[2] });
  }
  return out;
}

// paintTokens renders composer text with each token as a reference. It keeps
// the exact characters at the same weight (the icon covers the sigil), so the
// painted layer lines up glyph for glyph with the textarea above it.
export function paintTokens(text: string, tokens: Tokens, ranges: { start: number; end: number; text: string }[] = tokenRanges(text, tokens)) {
  const out: React.ReactNode[] = [];
  let last = 0;
  for (const r of ranges) {
    const t = tokens[r.text];
    out.push(text.slice(last, r.start));
    out.push(
      <span key={r.start} data-model-start={t.kind === "model" ? r.start : undefined} className={refCls(looks[t.kind].kind, false, "!font-normal")}>
        <span className="relative">
          <span className="text-transparent">{r.text[0]}</span>
          <span className="pointer-events-none absolute right-[0.16em] top-1/2 size-[0.88em] -translate-y-1/2 [&>*]:!block [&>*]:!size-full [&_svg]:!size-full">
            <TokenIcon kind={t.kind} value={t.value} />
          </span>
        </span>
        {r.text.slice(1)}
      </span>,
    );
    last = r.end;
  }
  out.push(text.slice(last));
  return out;
}

// TokenChip shows a token in a sent message: icon and label, with its full
// reference on hover. Files open the files side panel when clickable.
export function TokenChip({ kind, label, title }: { kind: TokenKind; label: string; title?: string }) {
  const openRef = useContext(FileRefContext);
  const value = title || label;
  const file = kind === "path" && openRef ? parseFileRef(value) : undefined;
  if (file && openRef) return <FileRefButton file={file} onOpen={openRef} />;
  const model = kind === "model" ? /^([^/]+)\/(\S+)(?:\s*\((.+)\))?$/.exec(value) : null;
  return (
    <span data-ref="" title={title} className={refCls(looks[kind].kind, false, "[overflow-wrap:anywhere]")}>
      <span className="whitespace-nowrap">
        <RefIcon><TokenIcon kind={kind} value={value} /></RefIcon>
        {model ? <>{modelName(model[2])}{model[3] && <span className="opacity-65"> {model[3]}</span>}</> : label.slice(0, 1)}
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
