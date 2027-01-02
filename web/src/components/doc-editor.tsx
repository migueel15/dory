import { CaretDown,CaretUp,Crosshair,X } from "@phosphor-icons/react";
import { Icon } from "./icon";
import { iconButton } from "./ui";
import { useQueryClient } from "@tanstack/react-query";
import { TaskItem,TaskList } from "@tiptap/extension-list";
import { Markdown } from "@tiptap/markdown";
import type { Node as PMNode } from "@tiptap/pm/model";
import { Plugin,PluginKey } from "@tiptap/pm/state";
import { Decoration,DecorationSet } from "@tiptap/pm/view";
import { Extension,useEditor,type Editor,type Extensions } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import { useEffect,useRef,useState } from "react";
import { ApiError } from "../api/client";
import { merge3 } from "../lib/merge3";
import { storage,storageKeys } from "../lib/storage";

// The Markdown editor of the documents the user and the agents edit: the plan
// of a task and the document artifacts.

// useFollowing is the choice, kept in this browser, of taking the view to each
// change of the agent; on by default.
export function useFollowing() {
  const [following, setFollowing] = useState(() => { try { return storage.get(storageKeys.planFollow) !== "0"; } catch { return true; } });
  const setFollow = (v: boolean) => { setFollowing(v); try { storage.set(storageKeys.planFollow, v ? "1" : "0"); } catch { /* per-browser only */ } };
  return [following, setFollow] as const;
}

// icon leaves only the icon, for a row of icon buttons.
export function FollowButton({ following, onChange, icon }: { following: boolean; onChange: (v: boolean) => void; icon?: boolean }) {
  return (
    <button type="button" onClick={() => onChange(!following)} aria-pressed={following} aria-label="Seguir al agente"
      title={following ? "Siguiendo al agente: la vista va a cada cambio. Pulsa para dejar de seguirlo" : "Seguir al agente: llevar la vista a cada cambio"}
      className={icon ? `${iconButton} ${following ? "!bg-accent-subtle !text-accent-text" : ""}` : `flex items-center gap-1 rounded-md px-1.5 py-0.5 ${following ? "bg-accent-mark/15 text-accent-text" : "hover:bg-slate-200/70 dark:hover:bg-raised"}`}>
      <Icon icon={Crosshair} weight={following ? "bold" : "regular"} className={icon ? "size-4" : "size-3.5"} />{!icon && "Seguir"}
    </button>
  );
}

export const syncLabel = (state: SyncState) => (state === "saving" ? "Guardando…" : state === "dirty" ? "Sin guardar" : "");

export type Doc = { revision: number; author: string; body: string };
// DocSource saves a document against the revision its text came from and reads
// the stored one again. delay is the typing pause before a save.
export type DocSource = { extensions?: Extensions; save: (body: string, revision: number) => Promise<Doc>; fetch: () => Promise<Doc>; delay: number };

export type SyncState = "saved" | "dirty" | "saving";

// useDocEditor keeps the editor and the stored plan in step. Typing saves on
// a short pause against the revision the text came from. A newer revision
// from the agent is shown as it arrives; when there is unsaved text, the two
// are merged by lines (lib/merge3) and the result is saved, so both writers
// keep their changes. Where both changed the same line, both versions stay.
export function useDocEditor(p: Doc | undefined, following: boolean, source: DocSource) {
  // base is the revision the editor text comes from; stored its Markdown.
  const base = useRef<number | undefined>(undefined);
  const stored = useRef("");
  const applying = useRef(false);
  const edits = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const [state, setState] = useState<SyncState>("saved");
  const stateRef = useRef(state);
  stateRef.current = state;
  const [error, setError] = useState<unknown>();
  const [notice, setNotice] = useState<string>();
  const [empty, setEmpty] = useState(true);
  const followRef = useRef(following);
  followRef.current = following;

  const save = async (ed: Editor) => {
    clearTimeout(timer.current);
    if (base.current === undefined) return;
    const md = ed.getMarkdown().trim();
    if (md === stored.current) { setState("saved"); stateRef.current = "saved"; apply(ed); return; }
    const at = edits.current;
    setState("saving");
    stateRef.current = "saving";
    try {
      const next = await source.save(md, base.current);
      base.current = next.revision;
      stored.current = next.body;
      setError(undefined);
      // Typing during the save leaves more to save.
      if (edits.current !== at) { setState("dirty"); stateRef.current = "dirty"; timer.current = setTimeout(() => save(ed), source.delay); }
      else { setState("saved"); stateRef.current = "saved"; apply(ed); }
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) {
        // Someone saved first: merge with their version and save again.
        setState("dirty");
        stateRef.current = "dirty";
        try {
          const fresh = await source.fetch();
          latest.current = fresh;
          rebase(ed, fresh);
        } catch (err) { setError(err); }
      } else { setError(e); setState("dirty"); }
    }
  };

  const editor = useEditor({
    extensions: [StarterKit.configure({ link: { openOnClick: false } }), TaskList, TaskItem.configure({ nested: true }), Markdown, Flash, SearchHighlight, ...(source.extensions ?? [])],
    content: "",
    contentType: "markdown",
    onUpdate: ({ editor: ed }) => {
      setEmpty(ed.isEmpty);
      if (applying.current) return;
      edits.current++;
      setState("dirty");
      stateRef.current = "dirty";
      clearTimeout(timer.current);
      timer.current = setTimeout(() => save(ed), source.delay);
    },
    onBlur: ({ editor: ed }) => { if (stateRef.current === "dirty") save(ed); },
  });

  // set replaces the text without counting it as an edit. Only the stretch
  // that differs is replaced, in one transaction, so the cursor and what the
  // user is writing elsewhere stay in place.
  const set = (ed: Editor, md: string) => {
    const next = parse(ed, md);
    const cur = ed.state.doc;
    const start = cur.content.findDiffStart(next.content);
    if (start === null) return;
    let { a: endA, b: endB } = cur.content.findDiffEnd(next.content)!;
    const overlap = start - Math.min(endA, endB);
    if (overlap > 0) { endA += overlap; endB += overlap; }
    applying.current = true;
    ed.view.dispatch(ed.state.tr.replace(start, endA, next.slice(start, endB)).setMeta("addToHistory", false));
    applying.current = false;
    setEmpty(ed.isEmpty);
  };

  // mark highlights the blocks that differ from old, and with scroll brings
  // the first one into view.
  const flashes = useRef(0);
  const mark = (ed: Editor, old: PMNode, scroll: boolean) => {
    const doc = ed.state.doc;
    const ranges = changedBlocks(old, doc).after.flatMap((pos) => { const n = doc.nodeAt(pos); return n ? [{ from: pos, to: pos + n.nodeSize }] : []; });
    if (!ranges.length) return;
    // A decoration, not a class on the DOM: the editor redraws its nodes and
    // would drop a class it does not know. Clearing first restarts the blink.
    applying.current = true;
    ed.view.dispatch(ed.state.tr.setMeta(flashKey, "clear").setMeta("addToHistory", false));
    ed.view.dispatch(ed.state.tr.setMeta(flashKey, ranges).setMeta("addToHistory", false));
    applying.current = false;
    const n = ++flashes.current;
    setTimeout(() => { if (n === flashes.current && !ed.isDestroyed) ed.view.dispatch(ed.state.tr.setMeta(flashKey, "clear").setMeta("addToHistory", false)); }, 2600);
    const first = ed.view.nodeDOM(ranges[0].from);
    if (scroll && first instanceof HTMLElement) first.scrollIntoView({ behavior: "smooth", block: "nearest" });
  };

  // rebase merges a newer stored version into unsaved text and saves the
  // result. The view does not move: the user is writing.
  const rebase = (ed: Editor, next: Doc) => {
    const norm = (md: string) => ed.markdown!.serialize(ed.markdown!.parse(md)).trim();
    const label = next.author === "agent" ? "Versión del agente" : "Otra versión";
    const merged = merge3(norm(stored.current), ed.getMarkdown().trim(), norm(next.body), label);
    const old = ed.state.doc;
    set(ed, merged.text);
    base.current = next.revision;
    stored.current = next.body;
    mark(ed, old, false);
    if (merged.conflicts) setNotice(`El agente cambió lo mismo que tú en ${merged.conflicts === 1 ? "un punto" : `${merged.conflicts} puntos`}: he dejado tu versión y, debajo, la suya citada. Quédate con la que quieras.`);
    // The merged text is not saved yet: mark it so before saving it.
    stateRef.current = "dirty";
    edits.current++;
    save(ed);
  };

  // Remote revisions: the first one loads the editor; later ones are shown
  // one at a time and every changed block blinks. The user is writing while
  // the editor has the focus: then a change waits for the user's next save,
  // merges with it and the view does not move. Otherwise it shows at once
  // and, when following, the view first goes to where it changes.
  const latest = useRef(p);
  latest.current = p;
  const busy = useRef(false);
  const apply = async (ed: Editor) => {
    const next = latest.current;
    // Two nodes may save the same revision number at once and the mesh keeps
    // one: a different body at the revision of the editor is a remote change.
    const same = next?.revision === base.current;
    if (busy.current || !next || (same && next.body === stored.current)) return;
    if (base.current === undefined) { applying.current = true; ed.commands.setContent(next.body, { contentType: "markdown", emitUpdate: false }); applying.current = false; setEmpty(ed.isEmpty); base.current = next.revision; stored.current = next.body; return; }
    if (next.revision < base.current) return;
    // A save in flight runs this again when it ends; its conflict merges.
    if (stateRef.current === "saving") return;
    // Unsaved text is saved first (now, or at the writer's pause), and the
    // save merges with the newer version.
    // At the same revision a save would not conflict, so merge now.
    if (stateRef.current === "dirty") { if (same) rebase(ed, next); else if (!ed.isFocused) save(ed); return; }
    const follow = followRef.current && !ed.isFocused;
    busy.current = true;
    try {
      const target = follow ? changedBlocks(ed.state.doc, parse(ed, next.body)).before[0] : undefined;
      const el = target === undefined ? null : (ed.view.nodeDOM(target) as HTMLElement | null);
      if (el) await reveal(el);
      const shown = latest.current!;
      if (stateRef.current !== "saved") return;
      const old = ed.state.doc;
      set(ed, shown.body);
      base.current = shown.revision;
      stored.current = shown.body;
      mark(ed, old, follow);
    } finally {
      busy.current = false;
    }
    // A revision that arrived meanwhile comes next.
    if (latest.current && latest.current.revision > (base.current ?? 0) && stateRef.current === "saved") apply(ed);
  };
  useEffect(() => { if (editor) apply(editor); }, [editor, p?.revision, p?.body]); // eslint-disable-line react-hooks/exhaustive-deps

  // Leaving the browser tab saves without waiting for the pause.
  useEffect(() => {
    const hidden = () => { if (editor && document.visibilityState === "hidden" && stateRef.current === "dirty") save(editor); };
    document.addEventListener("visibilitychange", hidden);
    return () => document.removeEventListener("visibilitychange", hidden);
  }, [editor]); // eslint-disable-line react-hooks/exhaustive-deps

  // Leaving with unsaved text saves it.
  useEffect(() => () => { if (editor && stateRef.current === "dirty") save(editor); }, [editor]); // eslint-disable-line react-hooks/exhaustive-deps

  return {
    editor,
    state,
    error,
    empty,
    notice,
    dismiss: () => setNotice(undefined),
  };
}

// Flash draws the blocks just changed by someone else with the plan-changed
// class, as node decorations that follow the document as it changes.
const flashKey = new PluginKey<DecorationSet>("plan-flash");
const Flash = Extension.create({
  name: "planFlash",
  addProseMirrorPlugins() {
    return [new Plugin<DecorationSet>({
      key: flashKey,
      state: {
        init: () => DecorationSet.empty,
        apply(tr, set) {
          const meta = tr.getMeta(flashKey) as "clear" | { from: number; to: number }[] | undefined;
          if (meta === "clear") return DecorationSet.empty;
          if (meta) return DecorationSet.create(tr.doc, meta.map(({ from, to }) => Decoration.node(from, to, { class: "plan-changed" })));
          return set.map(tr.mapping, tr.doc);
        },
      },
      props: { decorations: (state) => flashKey.getState(state) },
    })];
  },
});

type SearchMatch = { from: number; to: number };
type SearchPluginState = { query: string; index: number; matches: SearchMatch[]; decorations: DecorationSet };
const searchKey = new PluginKey<SearchPluginState>("doc-search");

function findDocMatches(doc: PMNode, query: string): SearchMatch[] {
  const q = query.toLowerCase();
  if (!q) return [];
  const matches: SearchMatch[] = [];
  doc.descendants((node, pos) => {
    if (!node.isTextblock) return true;
    const segments: { text: string; from: number; offset: number }[] = [];
    let full = "";
    node.forEach((child, off) => {
      if (child.isText && child.text) {
        segments.push({ text: child.text, from: pos + 1 + off, offset: full.length });
        full += child.text;
      }
    });
    if (!full) return false;
    const lower = full.toLowerCase();
    let idx = lower.indexOf(q);
    while (idx !== -1) {
      const end = idx + q.length;
      const toDocPos = (charOff: number) => {
        for (const seg of segments) {
          if (charOff <= seg.offset + seg.text.length) return seg.from + (charOff - seg.offset);
        }
        const last = segments[segments.length - 1];
        return last ? last.from + last.text.length : pos + 1;
      };
      matches.push({ from: toDocPos(idx), to: toDocPos(end) });
      idx = lower.indexOf(q, idx + Math.max(1, q.length));
    }
    return false;
  });
  return matches;
}

function buildSearchDecorations(doc: PMNode, matches: SearchMatch[], activeIndex: number): DecorationSet {
  if (!matches.length) return DecorationSet.empty;
  return DecorationSet.create(
    doc,
    matches.map((m, i) =>
      Decoration.inline(m.from, m.to, { class: i === activeIndex ? "doc-search-match doc-search-active" : "doc-search-match" }),
    ),
  );
}

const SearchHighlight = Extension.create({
  name: "docSearchHighlight",
  addProseMirrorPlugins() {
    return [new Plugin<SearchPluginState>({
      key: searchKey,
      state: {
        init: () => ({ query: "", index: 0, matches: [], decorations: DecorationSet.empty }),
        apply(tr, prev) {
          const meta = tr.getMeta(searchKey) as { query: string; index: number } | undefined;
          if (!meta && !tr.docChanged) return prev;
          const query = meta ? meta.query : prev.query;
          if (!query) return { query: "", index: 0, matches: [], decorations: DecorationSet.empty };
          const matches = findDocMatches(tr.doc, query);
          const rawIdx = meta ? meta.index : prev.index;
          const index = matches.length ? ((rawIdx % matches.length) + matches.length) % matches.length : 0;
          return { query, index, matches, decorations: buildSearchDecorations(tr.doc, matches, index) };
        },
      },
      props: { decorations: (state) => searchKey.getState(state)?.decorations ?? DecorationSet.empty },
    })];
  },
});

export function useDocSearch(editor: Editor | null) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const [total, setTotal] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  const sync = (q: string, idx: number, scroll: boolean) => {
    if (!editor || editor.isDestroyed) return;
    editor.view.dispatch(editor.state.tr.setMeta(searchKey, { query: q, index: idx }).setMeta("addToHistory", false));
    const st = searchKey.getState(editor.state);
    const count = st?.matches.length ?? 0;
    const active = st?.index ?? 0;
    setTotal(count);
    setIndex(active);
    if (scroll && count > 0) {
      requestAnimationFrame(() => {
        const el = editor.view.dom.querySelector(".doc-search-active");
        if (el instanceof HTMLElement) el.scrollIntoView({ behavior: "smooth", block: "center" });
      });
    }
  };

  useEffect(() => {
    if (!open) {
      sync("", 0, false);
      return;
    }
    sync(query, 0, true);
  }, [editor, open, query]); // eslint-disable-line react-hooks/exhaustive-deps

  const openSearch = () => {
    setOpen(true);
    requestAnimationFrame(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    });
  };

  const close = () => {
    setOpen(false);
    editor?.commands.focus();
  };

  const step = (delta: number) => {
    if (!total) return;
    const nextIdx = (index + delta + total) % total;
    sync(query, nextIdx, true);
  };

  return { open, query, setQuery, index, total, inputRef, openSearch, close, next: () => step(1), prev: () => step(-1) };
}

export function DocSearchBar({ search }: { search: ReturnType<typeof useDocSearch> }) {
  if (!search.open) return null;
  return (
    <div role="search" className="sticky top-2 z-20 ml-auto mr-3 mt-2 flex w-fit items-center gap-1 rounded-lg border border-slate-200 bg-white/95 px-2 py-1 text-xs shadow-md backdrop-blur dark:border-border dark:bg-surface/95">
      <input
        ref={search.inputRef}
        data-keyboard="static"
        type="text"
        value={search.query}
        onChange={(e) => search.setQuery(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape") { e.preventDefault(); search.close(); }
          else if (e.key === "Enter") { e.preventDefault(); if (e.shiftKey) search.prev(); else search.next(); }
        }}
        placeholder="Buscar en el documento…"
        aria-label="Buscar en el documento"
        className="w-44 bg-transparent text-xs text-slate-900 outline-none placeholder:text-slate-400 dark:text-text dark:placeholder:text-muted sm:w-56"
      />
      <span className="min-w-10 text-right tabular-nums text-[11px] text-slate-400 dark:text-muted">
        {search.query ? `${search.total ? search.index + 1 : 0} / ${search.total}` : ""}
      </span>
      <button type="button" onClick={search.prev} disabled={!search.total} title="Anterior (Shift+Enter)" aria-label="Coincidencia anterior"
        className="rounded p-0.5 text-slate-500 hover:bg-slate-100 disabled:opacity-35 dark:text-muted dark:hover:bg-raised">
        <Icon icon={CaretUp} className="size-3.5" />
      </button>
      <button type="button" onClick={search.next} disabled={!search.total} title="Siguiente (Enter)" aria-label="Coincidencia siguiente"
        className="rounded p-0.5 text-slate-500 hover:bg-slate-100 disabled:opacity-35 dark:text-muted dark:hover:bg-raised">
        <Icon icon={CaretDown} className="size-3.5" />
      </button>
      <button type="button" onClick={search.close} title="Cerrar (Esc)" aria-label="Cerrar búsqueda"
        className="rounded p-0.5 text-slate-500 hover:bg-slate-100 dark:text-muted dark:hover:bg-raised">
        <Icon icon={X} className="size-3.5" />
      </button>
    </div>
  );
}

function parse(ed: Editor, md: string): PMNode {
  return ed.schema.nodeFromJSON(ed.markdown!.parse(md));
}

// changedBlocks compares two documents and gives the positions of the
// innermost blocks that differ, in each of them: when a single list, list item
// or quote changed, it looks inside it, so one item is found and not the whole
// list. A pure insertion or deletion points at the block that follows it.
function changedBlocks(a: PMNode, b: PMNode) {
  const walk = (x: PMNode, y: PMNode, xStart: number, yStart: number): { before: number[]; after: number[] } => {
    const xs: [PMNode, number][] = [], ys: [PMNode, number][] = [];
    x.forEach((n, off) => xs.push([n, xStart + off]));
    y.forEach((n, off) => ys.push([n, yStart + off]));
    let s = 0;
    while (s < xs.length && s < ys.length && xs[s][0].eq(ys[s][0])) s++;
    let e = 0;
    while (e < xs.length - s && e < ys.length - s && xs[xs.length - 1 - e][0].eq(ys[ys.length - 1 - e][0])) e++;
    const rx = xs.slice(s, xs.length - e), ry = ys.slice(s, ys.length - e);
    if (rx.length === 1 && ry.length === 1 && rx[0][0].type === ry[0][0].type && !rx[0][0].isTextblock && rx[0][0].childCount > 0 && ry[0][0].childCount > 0) {
      return walk(rx[0][0], ry[0][0], rx[0][1] + 1, ry[0][1] + 1);
    }
    const at = (list: [PMNode, number][], all: [PMNode, number][]) => (list.length ? list.map(([, pos]) => pos) : all[s] ? [all[s][1]] : []);
    return { before: at(rx, xs), after: at(ry, ys) };
  };
  return walk(a, b, 0, 0);
}

// reveal scrolls el into view and resolves once it is there.
function reveal(el: HTMLElement) {
  return new Promise<void>((done) => {
    const r = el.getBoundingClientRect();
    if (r.top >= 80 && r.bottom <= window.innerHeight - 40) { done(); return; }
    el.scrollIntoView({ behavior: "smooth", block: "center" });
    let finished = false;
    const finish = () => { if (finished) return; finished = true; seen.disconnect(); clearTimeout(timer); setTimeout(done, 120); };
    const seen = new IntersectionObserver(([e]) => { if (e.intersectionRatio > 0.9 || (e.isIntersecting && e.intersectionRect.height >= 120)) finish(); }, { threshold: [0.5, 0.9, 1] });
    seen.observe(el);
    const timer = setTimeout(finish, 900);
  });
}
