import { ChatsCircle, Cpu, Lightning,TerminalWindow } from "@phosphor-icons/react";
import { Icon } from "../../components/icon";
import { useEffect,useLayoutEffect,useRef,useState } from "react";
import { api,type ArtifactSummary } from "../../api/client";
import { useArtifacts,usableIn } from "../../api/queries/artifacts";
import { ArtifactIcon, artifactKind } from "../../components/artifact-kind";
import { useCommandCatalog,useFileSuggestions,type SuggestSource } from "../../api/queries/suggest";
import { FileIcon } from "../../components/file-icon";
import { ModelPicker, type ModelOption, type ModelProvider } from "./model-picker";
import { useMobile } from "../../lib/use-mobile";
import { HoverCard } from "../../components/tooltip";
import { GithubGlyph, REF_ICON_SIZE, refCls } from "../../components/refs";
import { refStateLabel, refTone } from "../../lib/github-refs";
import { useRefSearch, type ProjectRefs } from "../github/project-refs";
import { envText, tokenDetail, useTokenOpener } from "./composer-tokens";
import { fuzzyFilter, fuzzyScore } from "../../lib/fuzzy";
import { useEnvironments } from "./environments";
import { EnvIcon } from "../../components/env-icon";
import { popupOption } from "../../components/ui";
import { tokenRanges, type Token, type Tokens } from "./token-text";

export type Suggestion = { key: string; label: string; hint?: string; insert: string; icon: React.ReactNode; token: Token };
export const titles = { "/": "Comandos", $: "Skills", "@": "Referencias", "#": "Issues y pull requests" } as const;

// Blocks, not grids: a tall icon would grow past its box.
const MENU_ICON = "block shrink-0 [&_*:not(svg_*)]:!block [&_*:not(svg_*)]:!size-full [&_img]:object-contain";

// useSuggest autocompletes the composer as in v1: /command (only at the
// start), $skill and @file of the thread's folder. A pick replaces the typed
// word with how the harness invokes it.
// Source is where the menu reads from: a thread, or the harness and project of
// a thread not created yet (no files, and no /clear: there is no session).
export type { CatalogEntry,SuggestSource } from "../../api/queries/suggest";
export const threadSource = (threadId: string, provider: string): SuggestSource => ({ key: [threadId, provider], commands: () => api.threadCommands(threadId), files: (q) => api.threadFiles(threadId, q) });

type Sigil = keyof typeof titles;
type Mention = { start: number; end: number; value: string; effort?: string; insertedText?: string };

type MentionCatalog = {
  models: ModelOption[];
  providers: ModelProvider[];
  effortsOf: (value: string) => { values: string[]; initial: string } | undefined;
  tokens: Tokens;
  // refs are the issues and pull requests of "#"; without them it stays text.
  refs?: ProjectRefs;
  // sides are the side chats "@" can refer to by title.
  sides?: { id: string; title: string }[];
};

export function useSuggest(catalogue: MentionCatalog, source: SuggestSource, text: string, area: React.RefObject<HTMLTextAreaElement | null>, setText: (t: string) => void, onToken: (insert: string, t: Token) => string = (insert) => insert, artifacts: { project: string | null; linked?: ArtifactSummary[] } = { project: null }) {
  const [word, setWord] = useState<{ start: number; sigil: Sigil; q: string } | null>(null);
  const mobile = useMobile();
  const [mention, setMention] = useState<Mention>();
  const pendingCaret = useRef<number | null>(null);
  // Editing a mention, the focus stays in the picker until it closes.
  const editedCaret = useRef<number | null>(null);
  useLayoutEffect(() => {
    const at = pendingCaret.current;
    if (at === null) return;
    pendingCaret.current = null;
    area.current?.focus();
    area.current?.setSelectionRange(at, at);
  });
  const quickPick = mention?.insertedText !== undefined;
  const [index, setIndex] = useState(0);
  const catalog = useCommandCatalog(source, { enabled: word?.sigil === "/" || word?.sigil === "$", staleTime: 60_000 });
  // Typing filters files on the server: wait for a pause so the query is not
  // fired on every key.
  const fileQ = word?.sigil === "@" ? word.q : undefined;
  const [debouncedFileQ, setDebouncedFileQ] = useState<string | undefined>(fileQ);
  useEffect(() => {
    if (!fileQ) { setDebouncedFileQ(fileQ); return; }
    const timer = window.setTimeout(() => setDebouncedFileQ(fileQ), 150);
    return () => window.clearTimeout(timer);
  }, [fileQ]);
  const files = useFileSuggestions(source, debouncedFileQ, { enabled: word?.sigil === "@" && !!source.files && debouncedFileQ !== undefined, staleTime: 30_000 });
  const q = word?.q ?? "";
  const entry = (e: { name: string; description: string; insert: string }, icon: React.ReactNode, kind: "command" | "skill"): Suggestion => ({ key: e.insert, label: e.insert, hint: e.description, insert: e.insert, icon, token: { kind, value: e.name, title: e.description, send: e.insert } });
  // Those of the thread come first; the rest stay few, so files are not pushed away.
  const reachable = useArtifacts({}, word?.sigil === "@").data;
  const byTitle = (a: ArtifactSummary) => [a.title];
  const linked = artifacts.linked ?? [];
  const others = (reachable ?? []).filter((a) => usableIn(artifacts.project)(a) && !linked.some((l) => l.id === a.id));
  const artifactItems: Suggestion[] = word?.sigil !== "@" ? [] : [...fuzzyFilter(linked, q, byTitle), ...fuzzyFilter(others, q, byTitle).slice(0, 6)]
    .map((a) => ({
      key: `artifact:${a.id}`,
      label: a.title,
      hint: `Artefacto · ${artifactKind(a.kind).label}`,
      insert: `@${a.title.replace(/\s+/g, "_")}`,
      icon: <ArtifactIcon kind={a.kind} />,
      token: { kind: "path", label: a.title, value: `artefacto «${a.title}» (id: ${a.id}${a.kind === "pdf" ? ", pdf" : ""})` },
    }));
  const sideItems: Suggestion[] = fuzzyFilter(catalogue.sides ?? [], q, (s) => [s.title])
    .map((s) => ({
      key: `side:${s.id}`, label: s.title, hint: "Chat lateral", insert: `@${s.title.replace(/\s+/g, "_")}`,
      icon: <Icon icon={ChatsCircle} className="size-4" />,
      token: { kind: "path" as const, label: s.title, value: `chat lateral «${s.title}» (id: ${s.id})` },
    }));
  const modelItems: Suggestion[] = word?.sigil !== "@" ? [] : !q ? [{
    key: "models", label: "Modelos", hint: "Modelo y razonamiento", icon: <Icon icon={Cpu} className="size-4" />,
    insert: "", token: { kind: "model", value: "" },
  }] : fuzzyFilter(
    catalogue.models.filter((model) => catalogue.providers.some((p) => p.id === model.provider && !p.disabled)),
    q,
    (model) => [model.label, model.modelId, model.provider],
  ).slice(0, 10).map((model) => ({
    key: model.value, label: model.label, hint: model.provider, icon: model.icon,
    insert: "", token: { kind: "model", value: model.value },
  }));
  const environments = useEnvironments();
  const envItems: Suggestion[] = word?.sigil !== "@" ? [] : fuzzyFilter(
    environments,
    q.length > 2 && fuzzyScore(q, "entornos") !== null ? "" : q,
    (e) => [e.name],
  ).map((e) => ({
      key: `env:${e.id}`, label: e.name, hint: `Entorno · ${e.state}`, insert: `@${e.name}`,
      icon: <span className={refCls("env", false, "!ml-0")}><EnvIcon icon={e.icon} os={e.os} name={e.name} /></span>,
      token: { kind: "env", value: e.id, label: e.name, send: `@${envText(e.name, e.id)}` },
    }));
  const refSearch = useRefSearch(catalogue.refs, word?.sigil === "#" ? word.q : undefined);
  const refItems: Suggestion[] = refSearch.items.map((r) => {
    const name = `${catalogue.refs?.several ? r.repo.split("/")[1] : ""}#${r.number}`;
    return {
      key: r.url, label: name, hint: `${r.state && r.state !== "open" ? `${refStateLabel(r.state)} · ` : ""}${r.title}`, insert: name,
      icon: <span className={refCls(refTone(r.pull, r.state), false, "!ml-0")}><GithubGlyph pull={r.pull} state={r.state} /></span>,
      token: { kind: "ref", value: r.url, title: r.title, label: name, send: r.url },
    };
  });
  const list: Suggestion[] = !word ? []
    : word.sigil === "#" ? refItems
    : word.sigil === "@" ? [
        ...modelItems,
        ...envItems,
        ...artifactItems,
        ...sideItems,
        ...(files.data ?? []).map((f) => ({ key: f, label: f.split("/").pop()!, hint: f, insert: `@${f.split("/").pop()}`, icon: <FileIcon path={f} />, token: { kind: "path" as const, value: f } })),
      ]
    : word.sigil === "/" ? [
        ...fuzzyFilter((catalog.data?.commands ?? []).filter((e) => source.files || e.insert !== "/clear"), q, (e) => [e.name, e.description]).map((e) => entry(e, <Icon icon={TerminalWindow} className="size-4 shrink-0 text-slate-400 dark:text-muted" />, "command")),
        ...fuzzyFilter(catalog.data?.skills ?? [], q, (e) => [e.name, e.description]).map((e) => entry(e, <Icon icon={Lightning} className="size-4 shrink-0 text-slate-400 dark:text-muted" />, "skill")),
      ]
    : fuzzyFilter(catalog.data?.skills ?? [], q, (e) => [e.name, e.description]).map((e) => entry(e, <Icon icon={Lightning} className="size-4 shrink-0 text-slate-400 dark:text-muted" />, "skill"));
  const shown = list.slice(0, 50);
  const track = () => {
    const el = area.current;
    if (!el) return;
    const before = text.slice(0, el.selectionStart);
    const inToken = tokenRanges(text, catalogue.tokens).some((r) => before.length > r.start && before.length <= r.end);
    // "#" also takes the words of a title; "# " is a heading and "#59 …" is done.
    const m = inToken ? null : /(^|\s)([/$@])([^\s/$@]*)$/.exec(before)
      ?? (catalogue.refs ? /(^|[\s(])(#)((?!\s|\d+\s)[^\n#]{0,40})$/.exec(before) : null);
    const start = m ? before.length - m[3].length - 1 : -1;
    // A command only makes sense at the start of the message.
    // Only touch state when the word changes: a no-op setState still re-runs
    // the whole composer, and this runs on every keystroke (effect and select).
    if (!m || (m[2] === "/" && start !== 0)) { if (word) setWord(null); return; }
    if (word && word.start === start && word.q === m[3]) return;
    setWord({ start, sigil: m[2] as Sigil, q: m[3] });
    setIndex(0);
  };
  useEffect(track, [text]); // eslint-disable-line react-hooks/exhaustive-deps
  // start writes the sign at the caret, as if typed, and opens its list.
  const start = (sigil: Sigil) => {
    const at = area.current?.selectionStart ?? text.length;
    const written = `${at > 0 && !/\s/.test(text[at - 1]) ? " " : ""}${sigil}`;
    pendingCaret.current = at + written.length;
    setText(text.slice(0, at) + written + text.slice(at));
  };
  const pick = (s: Suggestion) => {
    if (!word) return;
    const end = word.start + 1 + word.q.length;
    if (s.token.kind === "model") {
      setWord(null);
      const target = { start: word.start, end, value: s.token.value };
      if (!target.value) setMention(target);
      else {
        const efforts = catalogue.effortsOf(target.value);
        const inserted = insertModel(target, target.value, efforts?.initial ?? "");
        if (efforts) setMention(inserted);
      }
      return;
    }
    const written = onToken(s.insert, s.token);
    const next = `${text.slice(0, word.start)}${written} ${text.slice(end).replace(/^ /, "")}`;
    setText(next);
    setWord(null);
    requestAnimationFrame(() => { const el = area.current; if (el) { const at = word.start + written.length + 1; el.focus(); el.setSelectionRange(at, at); } });
  };
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (quickPick && e.key === "Escape") {
      e.preventDefault();
      setMention(undefined);
      return true;
    }
    if (mention || !shown.length) return false;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); setIndex((i) => (i + (e.key === "ArrowDown" ? 1 : shown.length - 1)) % shown.length); return true; }
    if (e.key === "Enter" || e.key === "Tab") { e.preventDefault(); pick(shown[index] ?? shown[0]); return true; }
    if (e.key === "Escape") { e.preventDefault(); setWord(null); return true; }
    return false;
  };
  const loading = word && (word.sigil === "#" ? !!catalogue.refs?.loading || refSearch.searching : word.sigil === "@" ? !!source.files && files.isPending : catalog.isPending);
  // The textarea covers the painted tokens, so the pointer finds them by position.
  const tokenAt = (event: React.MouseEvent<HTMLTextAreaElement>) => {
    const layer = event.currentTarget.previousElementSibling;
    if (!layer || event.currentTarget.readOnly) return;
    for (const el of layer.querySelectorAll<HTMLElement>("[data-token-start]")) {
      if (!Array.from(el.getClientRects()).some((r) =>
        event.clientX >= r.left && event.clientX <= r.right && event.clientY >= r.top && event.clientY <= r.bottom
      )) continue;
      const range = tokenRanges(text, catalogue.tokens).find((r) => r.start === Number(el.dataset.tokenStart));
      if (range) return { el, ...range, token: catalogue.tokens[range.text] };
    }
  };
  const [tip, setTip] = useState<{ el: HTMLElement; detail: string }>();
  const opener = useTokenOpener(Object.values(catalogue.tokens).some((t) => t.kind === "skill" || t.kind === "command"));
  // The token under the pointer is underlined when a click opens it.
  const marked = useRef<HTMLElement | undefined>(undefined);
  const mark = (el?: HTMLElement) => {
    if (marked.current === el) return;
    marked.current?.removeAttribute("data-hover");
    el?.setAttribute("data-hover", "");
    marked.current = el;
  };
  useEffect(() => { setTip(undefined); mark(); }, [text]); // eslint-disable-line react-hooks/exhaustive-deps
  const hover = {
    onMouseMove: (event: React.MouseEvent<HTMLTextAreaElement>) => {
      const hit = event.buttons ? undefined : tokenAt(event);
      const opens = !!hit && (hit.token.kind === "model" || !!opener(hit.token));
      event.currentTarget.style.cursor = opens ? "pointer" : "";
      mark(opens ? hit.el : undefined);
      if (hit?.el !== tip?.el) setTip(hit && { el: hit.el, detail: tokenDetail(hit.token) });
    },
    onMouseLeave: () => { setTip(undefined); mark(); },
  };
  // A click on a token opens what it names; on a model, the picker to change it.
  const openToken = (event: React.MouseEvent<HTMLTextAreaElement>) => {
    if (event.currentTarget.selectionStart !== event.currentTarget.selectionEnd) return;
    const hit = tokenAt(event);
    if (!hit) return;
    const open = opener(hit.token);
    if (!open && hit.token.kind !== "model") return;
    setWord(null);
    setTip(undefined);
    mark();
    if (open) { open(); return true; }
    setMention({ start: hit.start, end: hit.end, value: hit.token.value, effort: hit.token.effort });
    return true;
  };
  const insertModel = (target: Mention, value: string, effort: string) => {
    const model = catalogue.models.find((m) => m.value === value);
    if (!model) return;
    setWord(null);
    const { start, end } = target;
    const label = `@${model.provider}/${model.modelId}${effort ? " (" + effort + ")" : ""}`;
    const written = onToken(label, { kind: "model", value, effort, label: model.label, send: label });
    const suffix = text.slice(end);
    const inserting = target.effort === undefined || target.insertedText !== undefined;
    const space = inserting && !suffix.startsWith(" ") ? " " : "";
    const insertedText = text.slice(0, start) + written + space + suffix;
    const nextEnd = start + written.length;
    (inserting ? pendingCaret : editedCaret).current = nextEnd + (inserting ? 1 : 0);
    setText(insertedText);
    return { start, end: nextEnd, value, effort, insertedText };
  };
  // Typing, paste and dictation all commit the default and dismiss the picker.
  if (quickPick && mention.insertedText !== text) setMention(undefined);
  const menu = mention ? (
    <div className="absolute bottom-full left-3 z-30">
      <ModelPicker compact={mobile && !quickPick} keepComposerFocus={quickPick} models={catalogue.models} providers={catalogue.providers}
        selected={mention.value} effort={mention.effort ?? catalogue.effortsOf(mention.value)?.initial ?? ""}
        effortsOf={catalogue.effortsOf} onChange={(value, effort) => {
          const next = insertModel(mention, value, effort);
          if (next) setMention(quickPick || mention.effort === undefined ? next : { ...next, insertedText: undefined });
        }}
        onDismissMention={() => {
          if (editedCaret.current !== null) pendingCaret.current = editedCaret.current;
          editedCaret.current = null;
          setMention(undefined);
        }} />
    </div>
  ) : word && !(word.sigil === "#" && !shown.length && /\s/.test(word.q)) && (
    <div className="popup absolute inset-x-5 bottom-full z-30 mb-2 overflow-hidden">
      <p className="px-3 pb-1 pt-2 text-[0.6875rem] font-semibold uppercase tracking-wide text-slate-400 dark:text-muted">{titles[word.sigil]}{word.sigil === "#" && refSearch.searching && shown.length > 0 && <span className="font-normal normal-case tracking-normal"> · buscando en las cerradas…</span>}</p>
      <ul role="listbox" aria-label={titles[word.sigil]} className="max-h-36 overflow-y-auto p-1 sm:max-h-64">
        {shown.map((s, i) => (
          <li key={s.key}>
            <button type="button" role="option" aria-selected={i === index} onMouseDown={(e) => { e.preventDefault(); pick(s); }} onMouseEnter={() => setIndex(i)}
              className={popupOption(false, i === index)}>
              <span aria-hidden="true" className={`${REF_ICON_SIZE} ${MENU_ICON}`}>{s.icon}</span>
              <span className="shrink-0 font-medium">{s.label}</span>
              {s.hint && <span className="min-w-0 truncate text-[0.6875rem] text-slate-500 dark:text-muted">{s.hint}</span>}
            </button>
          </li>
        ))}
        {!shown.length && <li className="px-2 py-1.5 text-xs text-slate-400 dark:text-muted">{loading ? "Cargando…" : word.sigil === "/" ? "Este harness no tiene comandos." : word.sigil === "@" ? "Sin coincidencias." : word.sigil === "#" ? refSearch.failed ? "No se pudo buscar en GitHub entre las cerradas." : "No hay issues ni pull requests que coincidan." : "No hay skills que coincidan."}</li>}
      </ul>
    </div>
  );
  const card = tip && !mention && <HoverCard key={tip.detail} anchor={tip.el}><p className="max-w-80 whitespace-pre-line break-words font-medium leading-snug">{tip.detail}</p></HoverCard>;
  return { menu: <>{menu}{card}</>, start, track, onKeyDown, openToken, hover };
}

