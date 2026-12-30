import { useEffect,useState,type ReactNode } from "react";
import type { Project } from "../api/client";
import { firstCharacters,monogramOf } from "../lib/monogram";
import { ProjectIcon,usePhosphor } from "./project-icon";
import { Button,ErrorText,Input } from "./ui";

const TABS = { icons: "Iconos", emojis: "Emojis", monogram: "Monograma" };
type Tab = keyof typeof TABS;
const PAGE = 120;
const plain = (s: string) => s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");

type IconLook = Pick<Project, "name" | "icon" | "color">;

// IconChoices picks an icon, an emoji or a monogram. autoFocus puts the cursor in its search box.
export function IconChoices({ shown, disabled, pick, children, autoFocus = true }: {
  shown: IconLook; disabled: boolean; pick: (icon: string) => void; children?: ReactNode; autoFocus?: boolean;
}) {
  const [tab, setTab] = useState<Tab>(() => shown.icon.startsWith("ph:") ? "icons" : shown.icon.startsWith("emoji:") ? "emojis" : "monogram");
  return <>
    <div role="tablist" className="flex gap-1">
      {(Object.keys(TABS) as Tab[]).map((id) => (
        <button key={id} type="button" role="tab" aria-selected={id === tab} onClick={() => setTab(id)}
          className="flex-1 rounded-md px-2 py-1.5 text-sm text-slate-500 hover:bg-slate-100 aria-selected:bg-slate-200 aria-selected:font-medium aria-selected:text-slate-900 max-sm:min-h-11 dark:text-muted dark:hover:bg-raised dark:aria-selected:bg-raised dark:aria-selected:text-white">{TABS[id]}</button>
      ))}
    </div>
    {tab !== "emojis" && children}
    {tab === "icons" && <IconTab autoFocus={autoFocus} color={shown.color} value={shown.icon} onPick={pick} />}
    {tab === "emojis" && <EmojiTab autoFocus={autoFocus} value={shown.icon} onPick={pick} />}
    {tab === "monogram" && <MonogramTab key={shown.icon} project={shown} disabled={disabled} onPick={pick} />}
  </>;
}

const cell = "grid size-9 place-items-center justify-self-center rounded-md hover:bg-slate-100 aria-pressed:bg-slate-200 dark:hover:bg-raised dark:aria-pressed:bg-raised";

// SearchGrid is a searchable grid that grows as it is scrolled.
function SearchGrid<T>({ autoFocus, items, matches, render, placeholder }: { autoFocus: boolean; items: T[] | undefined; matches: (item: T, query: string) => boolean; render: (item: T) => ReactNode; placeholder: string }) {
  const [query, setQuery] = useState("");
  const [limit, setLimit] = useState(PAGE);
  const q = plain(query.trim());
  const found = (items ?? []).filter((i) => !q || matches(i, q));
  return (
    <>
      <input
        autoFocus={autoFocus}
        value={query}
        onChange={(e) => { setQuery(e.target.value); setLimit(PAGE); }}
        placeholder={placeholder}
        aria-label={placeholder}
        className="w-full rounded-md border-0 bg-slate-100 px-2.5 py-1.5 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-0 dark:bg-raised dark:text-text dark:placeholder:text-muted"
      />
      <div key={q} className="grid h-56 grid-cols-7 content-start gap-1 overflow-y-auto"
        onScroll={(e) => { const el = e.currentTarget; if (el.scrollHeight - el.scrollTop - el.clientHeight < 80 && limit < found.length) setLimit(limit + PAGE); }}>
        {found.slice(0, limit).map(render)}
        {items && found.length === 0 && <p className="col-span-full p-2 text-sm text-slate-500 dark:text-muted">Sin resultados.</p>}
        {!items && <p className="col-span-full p-2 text-sm text-slate-500 dark:text-muted">Cargando…</p>}
      </div>
    </>
  );
}

function IconTab({ autoFocus, color, value, onPick }: { autoFocus: boolean; color: string; value: string; onPick: (icon: string) => void }) {
  const icons = usePhosphor(true);
  return <SearchGrid autoFocus={autoFocus} items={icons && Object.keys(icons)} placeholder="Buscar icono (en inglés)…"
    matches={(name, q) => name.toLowerCase().includes(q.replace(/[\s-]+/g, ""))}
    render={(name) => (
      <button key={name} type="button" onClick={() => onPick(`ph:${name}`)} title={name} aria-label={name} aria-pressed={value === `ph:${name}`} className={cell}>
        <ProjectIcon project={{ name, icon: `ph:${name}`, color }} className="size-5" />
      </button>
    )} />;
}

type Emoji = { unicode: string; label: string; tags?: string[]; group?: number; order?: number };

function EmojiTab({ autoFocus, value, onPick }: { autoFocus: boolean; value: string; onPick: (icon: string) => void }) {
  const [emojis, setEmojis] = useState<Emoji[]>();
  const [error, setError] = useState<Error>();
  useEffect(() => {
    // Entries without a group are the pieces that build flags and skin tones.
    import("emojibase-data/es/compact.json").then((m) => setEmojis((m.default as Emoji[]).filter((e) => e.group !== undefined && e.group !== 2).sort((a, b) => a.order! - b.order!)), setError);
  }, []);
  if (error) return <ErrorText error={error} />;
  return <SearchGrid autoFocus={autoFocus} items={emojis} placeholder="Buscar emoji…"
    matches={(e, q) => e.unicode === q || plain([e.label, ...(e.tags ?? [])].join(" ")).includes(q)}
    render={(e) => (
      <button key={e.unicode} type="button" onClick={() => onPick(`emoji:${e.unicode}`)} title={e.label} aria-label={e.label} aria-pressed={value === `emoji:${e.unicode}`} className={`${cell} text-xl`}>{e.unicode}</button>
    )} />;
}

// MonogramTab writes own letters; left empty, they follow the project's name.
function MonogramTab({ project, disabled, onPick }: { project: IconLook; disabled: boolean; onPick: (icon: string) => void }) {
  const [letters, setLetters] = useState(project.icon.startsWith("mono:") ? project.icon.slice(5) : "");
  const own = firstCharacters(letters.trim(), 2).toUpperCase();
  return (
    <form className="space-y-2" onSubmit={(e) => { e.preventDefault(); onPick(own && `mono:${own}`); }}>
      <div className="flex items-center gap-3">
        <ProjectIcon project={{ ...project, icon: own && `mono:${own}` }} className="size-12" />
        <Input value={letters} onChange={(e) => setLetters(firstCharacters(e.target.value, 2))} placeholder={monogramOf(project.name)} aria-label="Letras del monograma" />
        <Button disabled={disabled}>Usar</Button>
      </div>
    </form>
  );
}
