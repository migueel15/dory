// Composer tokens: a /command, $skill, @file, @model, @environment or #pull request picked
// from the menu. The draft holds a short label after a blank gap where its icon
// is painted; what the agent receives travels apart, in the token.
export type TokenKind = "command" | "skill" | "path" | "ref" | "quote" | "model" | "env" | "thread";
export type Token = {
  kind: TokenKind;
  value: string; // the name, the file's path, the URL of a GitHub reference or the id of an environment
  title?: string;
  effort?: string;
  // label is what the composer shows, when it is not the inserted text.
  label?: string;
  // send is the exact text the agent receives. Files send their path.
  send?: string;
};
// ARTIFACT_TEXT reads an artifact as a mention is sent.
export const ARTIFACT_TEXT = /^artefacto «(.+)» \(id: ([\w-]+)(?:, \w+)?\)$/;
export type Tokens = Record<string, Token>; // keyed by the exact text in the composer
export type TokenRange = { start: number; end: number; text: string };

// GAP is the room of the icon and its space: two figure spaces, as wide as two
// digits, that never break from the label. TRAIL is the matching right padding
// inside the chip so the caret sits flush on its right edge, never inside it.
export const GAP = "\u2007\u2007";
export const TRAIL = "\u202f";
// A GitHub reference has two icons: the logo, and issue or pull request.
export const gapOf = (t: Token) => (t.kind === "ref" ? GAP + GAP : GAP);
const JOINER = "\u2060"; // invisible: tells apart two tokens with the same label

const sends = (t: Token) => (t.kind === "path" ? `@${t.value}` : t.send);

// tokenKey is the text a token takes in the draft. Tokens that send different
// things never share it: a repeated file name is written with its path.
export function tokenKey(tokens: Tokens, insert: string, token: Token): string {
  const label = token.label || insert.slice(1);
  const key = (text: string) => gapOf(token) + text.replace(/\s+/g, "\u00a0") + TRAIL;
  const free = (k: string) => !Object.hasOwn(tokens, k) || sends(tokens[k]) === sends(token);
  let k = key(label);
  if (!free(k) && token.kind === "path") k = key(token.value);
  while (!free(k)) k += JOINER;
  return k;
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// The token set is replaced (never mutated) on each change, so its identity
// caches the compiled matcher. The RegExp is reused across calls because
// matchAll clones it, leaving this lastIndex untouched.
const matchers = new WeakMap<Tokens, RegExp | null>();
function tokenMatcher(tokens: Tokens): RegExp | null {
  const cached = matchers.get(tokens);
  if (cached !== undefined) return cached;
  const keys = Object.keys(tokens).sort((a, b) => b.length - a.length).map(escape);
  const re = keys.length ? new RegExp(keys.join("|"), "g") : null;
  matchers.set(tokens, re);
  return re;
}

// tokenRanges finds where the known tokens sit in text. Their gap tells them
// from typed text; a token of an older draft, without it, must stand alone.
export function tokenRanges(text: string, tokens: Tokens): TokenRange[] {
  const re = tokenMatcher(tokens);
  if (!re) return [];
  const out: TokenRange[] = [];
  for (const m of text.matchAll(re)) {
    const start = m.index, end = start + m[0].length;
    if (!m[0].startsWith(GAP) && !(/^$|\s/.test(text.charAt(start - 1)) && /^$|\s/.test(text.charAt(end)))) continue;
    out.push({ start, end, text: m[0] });
  }
  return out;
}

// outgoing is the draft as the agent receives it, with each token in full.
export function outgoing(text: string, tokens: Tokens): string {
  return tokenRanges(text, tokens).reduceRight((value, r) => value.slice(0, r.start) + (sends(tokens[r.text]) ?? r.text) + value.slice(r.end), text);
}

// mentionedArtifacts are the ids of the artifacts a draft still refers to.
export const mentionedArtifacts = (text: string, tokens: Tokens): string[] =>
  tokenRanges(text, tokens).flatMap((r) => ARTIFACT_TEXT.exec(tokens[r.text].value)?.[2] ?? []);
