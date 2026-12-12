import { Cpu, GitPullRequest, Lightning, LinkSimple, Quotes, Terminal, type Icon } from "@phosphor-icons/react";
import { formatArtifactQuote } from "../chat/artifact-quote";
import { codeRefText } from "../chat/code-ref";
import { formatZoneQuote } from "../chat/zone-quote";
import type { DraftQuote } from "../chat/quote-selection";

// Composer tokens: a /command, $skill, @file or #pull request picked from the
// menu. In the draft they are plain characters (what the harness receives); the UI always
// shows them as one object, and they delete as a whole.
export type TokenKind = "command" | "skill" | "path" | "ref" | "quote" | "model";
export type Token = { kind: TokenKind; value: string; title?: string; effort?: string };
export type Tokens = Record<string, Token>; // keyed by the exact text in the composer

const looks: Record<TokenKind, { icon: Icon; color: string }> = {
  model: { icon: Cpu, color: "rounded bg-cyan-100 text-cyan-800 dark:bg-cyan-950 dark:text-cyan-300" },
  command: { icon: Terminal, color: "text-amber-600 dark:text-amber-400" },
  skill: { icon: Lightning, color: "text-violet-600 dark:text-violet-400" },
  path: { icon: LinkSimple, color: "text-sky-600 dark:text-sky-400" },
  ref: { icon: GitPullRequest, color: "text-emerald-600 dark:text-emerald-400" },
  quote: { icon: Quotes, color: "text-indigo-600 dark:text-indigo-400" },
};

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

// paintTokens renders composer text with each token as a chip. The chip keeps
// the exact characters at the same weight (the icon covers the sigil), so the
// painted layer lines up glyph for glyph with the textarea above it.
export function paintTokens(text: string, tokens: Tokens, ranges: { start: number; end: number; text: string }[] = tokenRanges(text, tokens)) {
  const out: React.ReactNode[] = [];
  let last = 0;
  for (const r of ranges) {
    const t = tokens[r.text];
    const { icon: Glyph, color } = looks[t.kind];
    out.push(text.slice(last, r.start));
    out.push(
      <span key={r.start} data-model-start={t.kind === "model" ? r.start : undefined} className={`underline decoration-current/30 underline-offset-2 ${color}`}>
        <span className="relative"><span className="text-transparent">{r.text[0]}</span><Glyph weight="bold" className="absolute right-[0.25em] top-1/2 size-[0.8em] -translate-y-1/2" /></span>{r.text.slice(1)}
      </span>,
    );
    last = r.end;
  }
  out.push(text.slice(last));
  return out;
}

// TokenChip shows a token in a sent message: icon and label, with its full
// reference on hover.
export function TokenChip({ kind, label, title }: { kind: TokenKind; label: string; title?: string }) {
  const { icon: Glyph, color } = looks[kind];
  return (
    <span title={title} className={`inline-flex items-baseline gap-1.5 font-medium ${color}`}>
      <Glyph weight="bold" aria-hidden="true" className="size-3.5 shrink-0 translate-y-0.5" />
      <span className="underline decoration-current/30 underline-offset-2">{label}</span>
    </span>
  );
}

// tokenize marks the objects of a sent message so Md shows them as chips:
// @files, $skills and /commands.
export function tokenize(text: string): string {
  const link = (kind: TokenKind, value: string) => `[${kind}](tok:${kind}:${encodeURIComponent(value)})`;
  let t = text.replace(/(^|\s)@([^\s`]+[^\s`.,;:])(?=\s|$|[.,;:])/g, (_, pre: string, p: string) => pre + link("path", p));
  t = t.replace(/(^|\s)\$([\w:.-]+)(?=\s|$|[.,;:])/g, (_, pre: string, k: string) => pre + link("skill", k));
  t = t.replace(/^\/([\w:.-]+)(?=\s|$)/, (_, c: string) => link("command", c));
  // Claude Code runs a skill as /name anywhere in the message.
  t = t.replace(/(\s)\/([\w:.-]+)(?=\s|$)/g, (_, pre: string, k: string) => pre + link("skill", k));
  return t;
}
