import { useCallback, useContext } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useSkills } from "../../api/queries/skills";
import { EnvIcon } from "../../components/env-icon";
import { ChatCircleText, Cpu, Desktop, FileText, GitPullRequest, Lightning, Quotes, Terminal, type Icon as PhosphorIcon } from "@phosphor-icons/react";
import { Icon } from "../../components/icon";
import { ModelLogo } from "../../components/model-logo";
import { FileIcon } from "../../components/file-icon";
import { modelName, providerLabels } from "../../components/model-label";
import { ArtifactRefContext, FileRefButton, FileRefContext, GithubGlyph, GithubMark, githubRoute, parseFileRef, REF_ICON, REF_ICON_SIZE, RefChipContext, refCls, RefIcon, type RefKind } from "../../components/refs";
import { formatArtifactQuote } from "../chat/artifact-quote";
import { codeRefText } from "../chat/code-ref";
import { formatZoneQuote } from "../chat/zone-quote";
import type { DraftQuote } from "../chat/quote-selection";
import { useEnvironments } from "./environments";
import { useGithubRef } from "../github/ref-state";
import { refTone } from "../../lib/github-refs";
import { GAP, TRAIL, gapOf, tokenRanges, type Token, type TokenKind, type TokenRange, type Tokens } from "./token-text";

// MODEL_TEXT reads provider/model (effort), as a mention is sent.
const MODEL_TEXT = /^([^/]+)\/(\S+)(?:\s*\((.+)\))?$/;

// ARTIFACT_TEXT reads an artifact as a mention is sent.
const ARTIFACT_TEXT = /^artefacto «(.+)» \(id: ([\w-]+)(?:, \w+)?\)$/;

// ENV_TEXT reads an environment as a mention is sent: agents take its id.
const ENV_TEXT = /^entorno «(.+)» \(id: ([\w-]+)\)$/;
export const envText = (name: string, id: string) => `entorno «${name.replace(/[»\s]+/g, " ").trim()}» (id: ${id})`;

// THREAD_TEXT reads a thread reference as a mention is sent: agents read it with get_thread.
const THREAD_TEXT = /^hilo «(.+)» \(id: ([\w-]+)\)$/;
export const threadText = (title: string, id: string) => `hilo «${title.replace(/[»\s]+/g, " ").trim() || "Sin título"}» (id: ${id})`;
export const threadLabel = (title: string, max = 42) => {
  const flat = title.replace(/[»\s]+/g, " ").trim() || "Sin título";
  if (flat.length <= max) return flat;
  const cut = flat.slice(0, max);
  const space = cut.lastIndexOf(" ");
  return `${(space > max * 0.5 ? cut.slice(0, space) : cut).trimEnd()}…`;
};

const looks: Record<TokenKind, { icon: PhosphorIcon; kind: RefKind }> = {
  model: { icon: Cpu, kind: "model" },
  command: { icon: Terminal, kind: "command" },
  skill: { icon: Lightning, kind: "skill" },
  path: { icon: FileText, kind: "file" },
  ref: { icon: GitPullRequest, kind: "github" },
  env: { icon: Desktop, kind: "env" },
  thread: { icon: ChatCircleText, kind: "thread" },
  quote: { icon: Quotes, kind: "quote" },
};

// EnvTokenIcon is the icon the environment has in the rest of Dory.
function EnvTokenIcon({ id }: { id: string }) {
  const env = useEnvironments().find((e) => e.id === id);
  return env ? <EnvIcon icon={env.icon} os={env.os} name={env.name} /> : <Icon icon={Desktop} />;
}

// TokenIcon is the icon of what a token names: the model's logo, the file's type…
function TokenIcon({ kind, value }: { kind: TokenKind; value: string }) {
  if (kind === "model") return <ModelLogo driver={value} model={value} compact />;
  if (kind === "path") return <FileIcon path={value} />;
  if (kind === "env") return <EnvTokenIcon id={value} />;
  const Glyph = looks[kind].icon;
  return <Icon icon={Glyph} weight={kind === "skill" ? "fill" : undefined} />;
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
  if (quote.side) return `Referencia al chat lateral «${quote.side.title.replace(/[»\s]+/g, " ").trim()}» (id: ${quote.side.id}). Lee su conversación con get_thread.`;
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
  const label = quote.origin ? `${quote.origin}: ${quoteLabel(quote.text)}` : quoteLabel(quote.text);
  const block = quoteBlock(label.replaceAll("»", "›"), quote.text).trim();
  return quote.reply ? `${block}\n\n**Respuesta a la cita**\n\n${quote.reply}` : block;
}

// The textarea is over the painted text, so it marks the token under the
// pointer with data-hover when a click opens it.
const TOKEN_LABEL = "decoration-1 underline-offset-[0.2em] group-data-hover/token:underline";

// PaintedToken is a token of the composer: its icon over the gap, its label, and
// for an issue or pull request, the color of its state.
function PaintedToken({ start, label, gap, token: t }: { start: number; label: string; gap: string; token: Token }) {
  const gh = t.kind === "ref" ? githubRoute(t.value) : undefined;
  const pull = gh?.kind === "pulls";
  const state = useGithubRef(gh && `${gh.owner}/${gh.repo}`, Number(gh?.number ?? 0))?.state;
  const icons = !gap ? [] : gh ? [<GithubMark />, <GithubGlyph pull={pull} state={state} />] : [<TokenIcon kind={t.kind} value={t.value} />];
  const trailIdx = label.lastIndexOf(TRAIL);
  const shown = trailIdx >= 0 ? label.slice(0, trailIdx) : label;
  const tail = trailIdx >= 0 ? label.slice(trailIdx) : "";
  return (
    <span data-token-start={start} className={refCls(gh ? refTone(pull, state) : looks[t.kind].kind, false, "group/token !font-normal", "composer")}>
      {gap && (
        <span className="relative">
          {gap}
          <span className="absolute right-[0.2em] top-1/2 flex -translate-y-1/2 gap-[0.14em]">
            {icons.map((icon, i) => <span key={i} className={`${REF_ICON_SIZE} ${REF_ICON}`}>{icon}</span>)}
          </span>
        </span>
      )}
      <span className={TOKEN_LABEL}>{shown}</span>{tail}
    </span>
  );
}

// paintTokens renders composer text with each token as a reference. It keeps
// the exact characters at the same weight, with the icon over the token's gap,
// so the painted layer lines up glyph for glyph with the textarea above it.
export function paintTokens(text: string, tokens: Tokens, ranges: TokenRange[] = tokenRanges(text, tokens)) {
  const out: React.ReactNode[] = [];
  let last = 0;
  for (const r of ranges) {
    const token = tokens[r.text];
    const gap = r.text.startsWith(GAP) ? gapOf(token) : "";
    out.push(text.slice(last, r.start));
    out.push(<PaintedToken key={r.start} start={r.start} label={r.text.slice(gap.length)} gap={gap} token={token} />);
    last = r.end;
  }
  out.push(text.slice(last));
  return out;
}

const modelDetail = (provider: string, id: string, effort?: string) =>
  `${providerLabels[provider] ?? provider} · ${id}${effort ? `\nRazonamiento: ${effort}` : ""}`;

// tokenDetail is everything a token stands for, shown when hovering it.
export function tokenDetail(t: Token): string {
  if (t.kind === "path") {
    const artifact = ARTIFACT_TEXT.exec(t.value);
    return artifact ? `Artefacto\n${artifact[1]}` : t.value;
  }
  if (t.kind === "model") {
    const m = MODEL_TEXT.exec((t.send ?? "").replace(/^@/, ""));
    return m ? modelDetail(m[1], m[2], m[3]) : t.value;
  }
  if (t.kind === "env") return `Entorno ${t.label ?? ""}\nid ${t.value}`;
  if (t.kind === "thread") return `Hilo ${t.label ?? ""}\nid ${t.value}`;
  const gh = t.kind === "ref" ? githubRoute(t.value) : undefined;
  if (gh) return `${gh.kind === "pulls" ? "Pull request" : "Issue"} #${gh.number} · ${gh.owner}/${gh.repo}\n${t.title ?? ""}`.trim();
  return [t.send ?? t.value, t.title].filter(Boolean).join("\n");
}

// useTokenOpener gives what a click on a token opens, as the same reference
// would in a message: a file or an artifact in the side panel, an issue or pull
// request in its page, an environment among the rest, and a skill in Dory's
// catalog when it is there. The others open nothing.
export function useTokenOpener(hasSkills: boolean) {
  const openFile = useContext(FileRefContext);
  const openArtifact = useContext(ArtifactRefContext);
  const navigate = useNavigate();
  const skills = useSkills({ enabled: hasSkills, staleTime: 60_000 }).data;
  return useCallback((t: Pick<Token, "kind" | "value">): (() => void) | undefined => {
    if (t.kind === "ref") {
      const gh = githubRoute(t.value);
      return gh && (() => void navigate({ to: "/github/$owner/$repo/$kind/$number", params: gh }));
    }
    if (t.kind === "env") return () => void navigate({ to: "/environments", search: { node: t.value } as never });
    if (t.kind === "thread") return () => void navigate({ to: "/threads/$threadId", params: { threadId: t.value } });
    if (t.kind === "path") {
      const artifact = ARTIFACT_TEXT.exec(t.value);
      if (artifact) return openArtifact ? () => openArtifact(artifact[2]) : undefined;
      return openFile ? () => openFile({ path: t.value }) : undefined;
    }
    // Claude Code runs a skill as a /command too.
    if ((t.kind === "skill" || t.kind === "command") && skills?.some((s) => s.name === t.value)) {
      return () => void navigate({ to: "/skills", search: { skill: t.value } });
    }
  }, [openFile, openArtifact, navigate, skills]);
}

// TokenChip shows a token in a sent message: icon and label, with its full
// reference on hover, and opens what it names on click.
export function TokenChip({ kind, label, title }: { kind: TokenKind; label: string; title?: string }) {
  const openRef = useContext(FileRefContext);
  const asChip = useContext(RefChipContext);
  const value = title || label;
  const skills = useSkills({ enabled: kind === "skill" || kind === "command", staleTime: 60_000 }).data;
  const effectiveKind: TokenKind = kind === "command" && skills?.some((s) => s.name === value) ? "skill" : kind;
  const opener = useTokenOpener(effectiveKind === "skill" || effectiveKind === "command");
  const file = effectiveKind === "path" && openRef ? parseFileRef(value) : undefined;
  if (file && openRef) return <FileRefButton file={file} onOpen={openRef} />;
  const model = effectiveKind === "model" ? MODEL_TEXT.exec(value) : null;
  const artifact = effectiveKind === "path" ? ARTIFACT_TEXT.exec(value) : null;
  const env = effectiveKind === "env" ? ENV_TEXT.exec(value) : null;
  const thread = effectiveKind === "thread" ? THREAD_TEXT.exec(value) : null;
  const target = env ? env[2] : thread ? thread[2] : value;
  const text = model ? modelName(model[2]) : artifact ? artifact[1] : env ? env[1] : thread ? threadLabel(thread[1]) : label;
  const detail = model ? modelDetail(model[1], model[2], model[3]) : artifact ? `Abrir el artefacto ${artifact[1]}` : env ? `Entorno ${env[1]}\nid ${env[2]}` : thread ? `Abrir el hilo ${thread[1]}\nid ${thread[2]}` : title;
  // A @word that is not a path may be anything: only artifacts open here.
  const open = effectiveKind === "path" && !artifact ? undefined : opener({ kind: effectiveKind, value: target });
  const body = <>
    <span className="whitespace-nowrap">
      <RefIcon><TokenIcon kind={effectiveKind} value={target} /></RefIcon>
      {model ? text : text.slice(0, 1)}
    </span>
    {!model && text.slice(1)}
  </>;
  const className = refCls(looks[effectiveKind].kind, !!open, "[overflow-wrap:anywhere]", asChip);
  return open
    ? <button type="button" data-ref="" onClick={open} title={detail} className={`${className} inline text-left`}>{body}</button>
    : <span data-ref="" title={detail} className={className}>{body}</span>;
}

const MODEL_PROVIDERS = "claude|codex|opencode|antigravity|openai|anthropic|gemini|deepseek|mistral|grok|qwen|meta|kimi|zhipu|minimax|copilot|cursor|ollama";
const MODEL_MENTION_RE = new RegExp(`(^|\\s)@((?:${MODEL_PROVIDERS})\\/[\\w.:/-]+(?:\\s*\\([^)\\n]+\\))?)(?=\\s|$|[.,;:])`, "gi");

// tokenize marks the objects of a sent message so Md shows them as chips:
// @models, @environments, @files, $skills and /commands.
export function tokenize(text: string): string {
  const link = (kind: TokenKind, value: string) => `[${kind}](tok:${kind}:${encodeURIComponent(value).replace(/[()]/g, (c) => (c === "(" ? "%28" : "%29"))})`;
  let t = text.replace(MODEL_MENTION_RE, (_, pre: string, m: string) => pre + link("model", m));
  t = t.replace(/(^|\s)@(entorno «[^\n]+?» \(id: [\w-]+\))/g, (_, pre: string, e: string) => pre + link("env", e));
  t = t.replace(/(^|\s)@(hilo «[^\n]+?» \(id: [\w-]+\))/g, (_, pre: string, th: string) => pre + link("thread", th));
  t = t.replace(/(^|\s)@(artefacto «[^\n]+?» \(id: [\w-]+(?:, \w+)?\))/g, (_, pre: string, a: string) => pre + link("path", a));
  t = t.replace(/(^|\s)@([^\s`]+[^\s`.,;:])(?=\s|$|[.,;:])/g, (_, pre: string, p: string) => pre + link("path", p));
  t = t.replace(/(^|\s)\$([\w:.-]+)(?=\s|$|[.,;:])/g, (_, pre: string, k: string) => pre + link("skill", k));
  t = t.replace(/^\/([\w:.-]+)(?=\s|$)/, (_, c: string) => link("command", c));
  // Claude Code runs a skill as /name anywhere in the message.
  t = t.replace(/(\s)\/([\w:.-]+)(?=\s|$)/g, (_, pre: string, k: string) => pre + link("skill", k));
  return t;
}
