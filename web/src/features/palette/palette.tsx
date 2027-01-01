import { MagnifyingGlass, PencilSimpleLine, X } from "@phosphor-icons/react";
import { useParams } from "@tanstack/react-router";
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import type { Task } from "../../api/client";
import { useSearchGithub, useSearchTasks } from "../../api/queries/github";
import { Icon } from "../../components/icon";
import { iconButton, Input } from "../../components/ui";
import { CATEGORIES, githubEntry, glyph, taskEntry, useEntries, type Category, type Entry, type Go, type Group } from "./entries";
import { buildIndex, searchIndex, type SearchIndex } from "./palette-search";

// In "Todo" each group shows its best ones; a category shows many more.
const PER_GROUP = 5;
const PER_CATEGORY = 60;

type Section = { id: string; label: string; entries: Entry[]; total: number; category?: Category };

// Each list is indexed the first time it is searched, and once while it does not change.
const indexes = new WeakMap<Entry[], SearchIndex<Entry>>();
function indexOf(entries: Entry[]) {
  let index = indexes.get(entries);
  if (!index) indexes.set(entries, index = buildIndex(entries));
  return index;
}

const section = (g: Group, entries: Entry[], category: Category): Section =>
  ({ id: g.id, label: g.label, entries: entries.slice(0, category === "all" ? PER_GROUP : PER_CATEGORY), total: entries.length, category: category === "all" ? g.category : undefined });

// Without a query, "Todo" is where to go next: the last threads and the actions.
function startSections(groups: Group[], category: Category, threadId?: string): Section[] {
  if (category !== "all") return groups.filter((g) => g.category === category).map((g) => section(g, g.entries, category));
  return groups.filter((g) => g.category === "threads" || g.category === "actions").map((g) => g.id === "threads"
    ? { ...section(g, g.entries.filter((e) => e.id !== `thread:${threadId}`), category), label: "Hilos recientes" }
    : { ...section(g, g.entries, category), entries: g.entries });
}

const chip = "grid h-5 min-w-5 place-items-center rounded border border-slate-200 bg-slate-50 px-1.5 text-[0.6875rem] font-medium text-slate-600 dark:border-border-strong dark:bg-raised dark:text-text-secondary";
const Keys = ({ keys }: { keys: string }) => <span className="hidden shrink-0 items-center gap-1 sm:flex">{keys.split("+").map((k) => <kbd key={k} className={`font-sans ${chip}`}>{k}</kbd>)}</span>;

export function Palette({ initial, go, actions, onNewThread, onClose }: { initial: Category; go: Go; actions: Group[]; onNewThread: (text: string) => void; onClose: () => void }) {
  const { threadId } = useParams({ strict: false }) as { threadId?: string };
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState(initial);
  const q = query.trim();
  const { groups, failed, projectOf, cards } = useEntries(go, actions);

  // What only the server knows is asked when the typing pauses. GitHub allows few
  // searches a minute, so it waits for a longer pause.
  const asked = useSettled(q, 200), askedGithub = useSettled(q, 450);
  const wantsTasks = (category === "all" || category === "tasks") && q.length >= 2 && !q.startsWith("#");
  const wantsGithub = (category === "all" || category === "pulls" || category === "issues") && (q.length >= 3 || /^#\d+$/.test(q));
  const remote = { staleTime: 60_000, retry: false };
  const tasks = useSearchTasks(asked, { ...remote, enabled: asked === q && wantsTasks });
  const github = useSearchGithub(askedGithub, { ...remote, enabled: askedGithub === q && wantsGithub });
  const asking = (wantsTasks && (asked !== q || tasks.isFetching)) || (wantsGithub && (askedGithub !== q || github.isFetching));

  const local = useMemo(() => {
    if (!q) return { sections: startSections(groups, category, threadId), seen: new Set<string>() };
    const seen = new Set<string>();
    const found = groups.filter((g) => category === "all" || g.category === category).map((g) => {
      const { items: all, best } = searchIndex(indexOf(g.entries), q);
      for (const e of all) seen.add(e.id);
      const items = category === "all" ? all.filter((e) => !e.task) : all;
      return { best, section: section(g, items, category) };
    }).filter((f) => f.section.total > 0);
    // The group with the best match goes first; equal ones keep their place.
    return { sections: found.sort((a, b) => a.best - b.best).map((f) => f.section), seen };
  }, [groups, category, q, threadId]);

  // Always below: what is already on screen never moves when the answers arrive.
  const late = useMemo<Section[]>(() => {
    const byID = new Map((cards ?? []).map((c) => [c.id, c]));
    const more = (id: string, label: string, entries: Entry[]) => {
      const fresh = entries.filter((e) => !local.seen.has(e.id));
      return fresh.length ? [{ id, label, entries: fresh.slice(0, category === "all" ? PER_GROUP : PER_CATEGORY), total: fresh.length }] : [];
    };
    return [
      ...more("late-tasks", "Tareas que lo mencionan", wantsTasks && asked === q ? (tasks.data ?? []).map((h) => {
        const card = byID.get(h.id) ?? { id: h.id, title: h.title };
        return taskEntry(card, projectOf.get((h.record as Task).project_id ?? "")?.name, go);
      }) : []),
      ...more("late-github", "Más en GitHub", wantsGithub && askedGithub === q ? (github.data?.items ?? []).filter((i) => category === "all" || i.kind === category).map((i) => githubEntry({ ...i, kind: i.kind === "pulls" ? "pulls" : "issues" }, go)) : []),
    ];
  }, [q, asked, askedGithub, cards, local, category, wantsTasks, wantsGithub, tasks.data, github.data, projectOf, go]);

  const create = useMemo<Section[]>(() => (q && category === "all" ? [{
    id: "create", label: "Crear", total: 1, entries: [{ id: "create:thread", title: `Nuevo hilo con «${q}»`, icon: glyph(PencilSimpleLine), keys: "Tab", run: () => onNewThread(q) }],
  }] : []), [q, category, onNewThread]);
  const sections = useMemo(() => [...local.sections, ...late, ...create].filter((s) => s.entries.length > 0), [local, late, create]);
  const shown = useMemo(() => sections.flatMap((s) => s.entries), [sections]);

  // The choice belongs to what is typed: another query starts again at the first one.
  const scope = `${category}\n${q}`;
  const [choice, setChoice] = useState({ scope, id: "" });
  const at = Math.max(0, choice.scope === scope ? shown.findIndex((e) => e.id === choice.id) : 0);
  const current = shown[at];
  const scopeRef = useRef(scope);
  useLayoutEffect(() => { scopeRef.current = scope; });
  const select = useCallback((id: string) => setChoice((c) => (c.id === id && c.scope === scopeRef.current ? c : { scope: scopeRef.current, id })), []);
  const run = useCallback((e?: Entry) => { if (!e) return; onClose(); e.run(); }, [onClose]);

  const list = useRef<HTMLDivElement>(null);
  const tabs = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => { list.current?.scrollTo({ top: 0 }); }, [scope]);
  useEffect(() => { tabs.current?.querySelector("[aria-selected=true]")?.scrollIntoView({ block: "nearest", inline: "center" }); }, [category]);
  const move = (by: number) => {
    const to = (at + by + shown.length) % shown.length;
    const next = shown[to];
    if (!next) return;
    select(next.id);
    // The first one also shows the title of its group.
    if (to === 0) list.current?.scrollTo({ top: 0 });
    else document.getElementById(rowID(next.id))?.scrollIntoView({ block: "nearest" });
  };

  // The arrows change of category once the cursor has nowhere to go; after that,
  // both ways until something is typed.
  const browsing = useRef(false);
  const browse = (e: KeyboardEvent<HTMLInputElement>, by: number) => {
    const box = e.currentTarget;
    const edge = by < 0 ? 0 : box.value.length;
    if (!browsing.current && (box.selectionStart !== edge || box.selectionEnd !== edge)) return;
    e.preventDefault();
    browsing.current = true;
    const i = CATEGORIES.findIndex(([id]) => id === category);
    setCategory(CATEGORIES[(i + by + CATEGORIES.length) % CATEGORIES.length][0]);
  };
  const key = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing) return;
    const plain = !e.ctrlKey && !e.altKey && !e.metaKey && !e.shiftKey;
    if (e.key === "ArrowDown") { e.preventDefault(); move(1); }
    else if (e.key === "ArrowUp") { e.preventDefault(); move(-1); }
    else if (e.key === "ArrowLeft" && plain) browse(e, -1);
    else if (e.key === "ArrowRight" && plain) browse(e, 1);
    else if (e.key === "Enter") { e.preventDefault(); run(current); }
    else if (e.key === "Tab") { e.preventDefault(); if (plain) { onClose(); onNewThread(q); } }
    else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); onClose(); }
  };

  return (
    <div data-no-swipe className="safe-area fixed inset-0 z-[60] flex items-start justify-center bg-black/50 p-2 sm:p-4 sm:pt-[14vh]" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div role="dialog" aria-modal="true" aria-label="Comandos" className="notif-in flex h-full w-full max-w-[49rem] flex-col overflow-hidden rounded-xl border border-slate-200 bg-white shadow-xl sm:h-[35.5rem] sm:max-h-[72vh] dark:border-border-strong dark:bg-surface">
        <div className="flex h-12 shrink-0 items-center gap-3 border-b border-slate-200 pl-4 pr-2 sm:pr-4 dark:border-border">
          {asking ? <span role="status" aria-label="Buscando" className="grid size-5 shrink-0 place-items-center"><span className="size-4 animate-spin rounded-full border-2 border-slate-300 border-t-transparent dark:border-border-strong dark:border-t-transparent" /></span>
            : <Icon icon={MagnifyingGlass} className="size-5 shrink-0 text-slate-500 dark:text-muted" />}
          <Input bare autoFocus value={query} onChange={(e) => { browsing.current = false; setQuery(e.target.value); }} onPointerDown={() => { browsing.current = false; }} onKeyDown={key}
            role="combobox" aria-expanded="true" aria-controls="palette-list" aria-activedescendant={current && rowID(current.id)} aria-autocomplete="list" autoComplete="off" autoCorrect="off" spellCheck={false}
            placeholder="Buscar hilos, tareas, acciones, ajustes…" aria-label="Buscar en Dory" className="min-w-0 flex-1 !text-base" />
          <button type="button" tabIndex={-1} onClick={() => { onClose(); onNewThread(q); }} className="hidden shrink-0 items-center gap-2 text-[0.8125rem] font-medium text-slate-600 hover:text-slate-900 sm:flex dark:text-text-secondary dark:hover:text-text">
            Nuevo hilo<kbd className={`font-sans ${chip}`}>Tab</kbd>
          </button>
          <button type="button" title="Cerrar" aria-label="Cerrar" onClick={onClose} className={`${iconButton} !h-11 !min-w-11 sm:hidden`}><Icon icon={X} className="size-5" /></button>
        </div>
        <div ref={tabs} role="tablist" aria-label="Categorías" className="no-scrollbar flex shrink-0 gap-0.5 overflow-x-auto px-2 pt-2">
          {CATEGORIES.map(([id, label]) => (
            <button key={id} type="button" role="tab" tabIndex={-1} aria-selected={id === category} aria-controls="palette-list"
              onMouseDown={(e) => e.preventDefault()} onClick={() => { browsing.current = true; setCategory(id); }}
              className={`h-11 shrink-0 whitespace-nowrap rounded-md px-2 text-[0.8125rem] font-medium sm:h-8 ${id === category ? "bg-slate-100 text-slate-900 dark:bg-hover dark:text-text" : "text-slate-500 hover:text-slate-900 dark:text-muted dark:hover:text-text"}`}>{label}</button>
          ))}
        </div>
        <div ref={list} id="palette-list" role="listbox" aria-label="Resultados" onMouseDown={(e) => e.preventDefault()} className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 pb-2">
          {shown.length === 0 && <p className="px-3 py-6 text-center text-sm text-slate-500 dark:text-muted">{asking ? "Buscando…" : q ? `Nada coincide con «${q}».` : "No hay nada aquí todavía."}</p>}
          {sections.map((s) => (
            <div key={s.id} role="group" aria-label={s.label}>
              <div className="flex items-baseline justify-between gap-3 px-3 pb-1 pt-3 text-[0.8125rem] font-medium text-slate-500 dark:text-muted">
                <span>{s.label}</span>
                {s.total > s.entries.length && (s.category
                  ? <button type="button" tabIndex={-1} onClick={() => setCategory(s.category!)} className="tabular-nums hover:text-slate-900 dark:hover:text-text">Ver {s.total}</button>
                  : <span className="tabular-nums">{s.entries.length} de {s.total}</span>)}
              </div>
              {s.entries.map((e) => <Row key={e.id} entry={e} selected={e === current} onSelect={select} onRun={run} />)}
            </div>
          ))}
          {failed && <p className="px-3 pt-3 text-[0.8125rem] text-danger-text">No se pudieron leer todos los datos de Dory.</p>}
          {askedGithub === q && wantsGithub && !github.isFetching && (github.isError || github.data?.incomplete) && <p className="px-3 pt-3 text-[0.8125rem] text-danger-text">GitHub no completó la búsqueda.</p>}
        </div>
        <div aria-hidden="true" className="hidden h-11 shrink-0 items-center justify-end gap-4 border-t border-slate-200 px-4 text-[0.8125rem] text-slate-500 sm:flex dark:border-border dark:text-muted">
          <span className="flex items-center gap-1.5"><kbd className={`font-sans ${chip}`}>↵</kbd>Abrir</span>
          <span className="flex items-center gap-1.5"><kbd className={`font-sans ${chip}`}>↑</kbd><kbd className={`font-sans ${chip}`}>↓</kbd>Moverse</span>
          <span className="flex items-center gap-1.5"><kbd className={`font-sans ${chip}`}>←</kbd><kbd className={`font-sans ${chip}`}>→</kbd>Categoría</span>
          <span className="flex items-center gap-1.5"><kbd className={`font-sans ${chip}`}>Esc</kbd>Cerrar</span>
        </div>
      </div>
    </div>
  );
}

// useSettled is the value once it has not changed for a while.
function useSettled(value: string, ms: number) {
  const [settled, setSettled] = useState(value);
  useEffect(() => { const timer = window.setTimeout(() => setSettled(value), ms); return () => clearTimeout(timer); }, [value, ms]);
  return settled;
}

const rowID = (id: string) => `palette-${id.replace(/\s+/g, "_")}`;

// Row is memoized: moving the selection only draws the two rows that change.
const Row = memo(function Row({ entry, selected, onSelect, onRun }: { entry: Entry; selected: boolean; onSelect: (id: string) => void; onRun: (e: Entry) => void }) {
  return (
    // mousemove and not mouseenter: scrolling with the keyboard under a still pointer must not steal the selection.
    <div id={rowID(entry.id)} role="option" aria-selected={selected} onMouseMove={() => onSelect(entry.id)} onClick={() => onRun(entry)}
      className={`flex min-h-11 cursor-pointer items-center gap-3 rounded-lg px-3 ${selected ? "bg-slate-100 dark:bg-hover" : ""}`}>
      {entry.icon()}
      <span className="min-w-0 flex-1 truncate text-[0.9375rem] text-slate-900 dark:text-text">{entry.title}</span>
      {entry.hint && <span className="hidden max-w-[35%] truncate text-[0.8125rem] text-slate-500 sm:block dark:text-muted">{entry.hint}</span>}
      {entry.meta && <span className={`shrink-0 text-[0.8125rem] tabular-nums ${entry.metaTone ?? "text-slate-500 dark:text-muted"}`}>{entry.meta}</span>}
      {entry.keys && <Keys keys={entry.keys} />}
    </div>
  );
});
