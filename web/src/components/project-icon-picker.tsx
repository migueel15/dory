import { useQueryClient } from "@tanstack/react-query";
import { useEffect,useState,type ReactNode } from "react";
import type { Project } from "../api/client";
import { qk } from "../api/queries/keys";
import { useSetProjectLook } from "../api/queries/projects";
import { useOutside } from "../features/composer/model-picker";
import { firstCharacters,monogramOf } from "../lib/monogram";
import { PROJECT_COLORS,ProjectIcon,usePhosphor } from "./project-icon";
import { Button,ErrorText,Input } from "./ui";

const TABS = { icons: "Iconos", emojis: "Emojis", monogram: "Monograma" };
type Tab = keyof typeof TABS;
const PAGE = 120;
const plain = (s: string) => s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");

// ProjectIconPicker shows the project's icon and changes it and its color.
export function ProjectIconPicker({ project }: { project: Project }) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const box = useOutside(open, () => setOpen(false));
  const save = useSetProjectLook(project.id, {
    onSuccess: () => { qc.invalidateQueries({ queryKey: qk.projects() }); qc.invalidateQueries({ queryKey: qk.project(project.id) }); },
  });
  // The choice shows at once, while it is being saved.
  const shown = { ...project, ...(save.isPending ? save.variables : undefined) };
  const pick = (icon: string) => { if (!save.isPending) save.mutate({ icon, color: shown.color }); };
  return (
    <div ref={box} className="relative shrink-0" onKeyDown={(e) => { if (e.key === "Escape") setOpen(false); }}>
      <button type="button" onClick={() => setOpen(!open)} aria-expanded={open} title="Cambiar icono y color" aria-label="Cambiar icono y color"
        className="grid size-14 place-items-center rounded-xl border border-slate-200 bg-white hover:border-slate-400 dark:border-border dark:bg-surface dark:hover:border-muted">
        <ProjectIcon project={shown} className="size-8" />
      </button>
      {open && (
        <div className="notif-in absolute left-0 top-16 z-30 w-80 max-w-[calc(100vw-3rem)] space-y-2 rounded-lg border border-slate-200 bg-white p-2.5 shadow-xl dark:border-border dark:bg-surface">
          <IconChoices shown={shown} disabled={save.isPending} pick={pick}>
            <div className="flex justify-between">
              {Object.entries(PROJECT_COLORS).map(([id, c]) => (
                <button key={id} type="button" disabled={save.isPending} onClick={() => save.mutate({ icon: shown.icon, color: id })} title={c.name} aria-label={c.name} aria-pressed={id === shown.color}
                  className={`size-6 rounded-full border-2 border-white dark:border-surface ${c.swatch} ${id === shown.color ? "ring-2 ring-slate-900 dark:ring-white" : ""}`} />
              ))}
            </div>
          </IconChoices>
          <ErrorText error={save.error} />
        </div>
      )}
    </div>
  );
}

type IconLook = Pick<Project, "name" | "icon" | "color">;

export function IconChoices({ shown, disabled, pick, children }: {
  shown: IconLook; disabled: boolean; pick: (icon: string) => void; children?: ReactNode;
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
    {tab === "icons" && <IconTab color={shown.color} value={shown.icon} onPick={pick} />}
    {tab === "emojis" && <EmojiTab value={shown.icon} onPick={pick} />}
    {tab === "monogram" && <MonogramTab key={shown.icon} project={shown} disabled={disabled} onPick={pick} />}
  </>;
}

const cell = "grid size-9 place-items-center justify-self-center rounded-md hover:bg-slate-100 aria-pressed:bg-slate-200 dark:hover:bg-raised dark:aria-pressed:bg-raised";

// SearchGrid is a searchable grid that grows as it is scrolled.
function SearchGrid<T>({ items, matches, render, placeholder }: { items: T[] | undefined; matches: (item: T, query: string) => boolean; render: (item: T) => ReactNode; placeholder: string }) {
  const [query, setQuery] = useState("");
  const [limit, setLimit] = useState(PAGE);
  const q = plain(query.trim());
  const found = (items ?? []).filter((i) => !q || matches(i, q));
  return (
    <>
      <input
        autoFocus
        value={query}
        onChange={(e) => { setQuery(e.target.value); setLimit(PAGE); }}
        placeholder={placeholder}
        aria-label={placeholder}
        className="w-full rounded-md border-0 bg-slate-100 px-2.5 py-1.5 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-0 dark:bg-raised dark:text-text dark:placeholder:text-muted"
      />
      <div key={q} className="grid h-56 grid-cols-7 content-start gap-1 overflow-y-auto"
        onScroll={(e) => { const el = e.currentTarget; if (el.scrollHeight - el.scrollTop - el.clientHeight < 80 && limit < found.length) setLimit(limit + PAGE); }}>
        {found.slice(0, limit).map(render)}
        {items && found.length === 0 && <p className="col-span-full p-2 text-sm text-slate-500">Sin resultados.</p>}
        {!items && <p className="col-span-full p-2 text-sm text-slate-500">Cargando…</p>}
      </div>
    </>
  );
}

function IconTab({ color, value, onPick }: { color: string; value: string; onPick: (icon: string) => void }) {
  const icons = usePhosphor(true);
  return <SearchGrid items={icons && Object.keys(icons)} placeholder="Buscar icono (en inglés)…"
    matches={(name, q) => name.toLowerCase().includes(q.replace(/[\s-]+/g, ""))}
    render={(name) => (
      <button key={name} type="button" onClick={() => onPick(`ph:${name}`)} title={name} aria-label={name} aria-pressed={value === `ph:${name}`} className={cell}>
        <ProjectIcon project={{ name, icon: `ph:${name}`, color }} className="size-5" />
      </button>
    )} />;
}

type Emoji = { unicode: string; label: string; tags?: string[]; group?: number; order?: number };

function EmojiTab({ value, onPick }: { value: string; onPick: (icon: string) => void }) {
  const [emojis, setEmojis] = useState<Emoji[]>();
  const [error, setError] = useState<Error>();
  useEffect(() => {
    // Entries without a group are the pieces that build flags and skin tones.
    import("emojibase-data/es/compact.json").then((m) => setEmojis((m.default as Emoji[]).filter((e) => e.group !== undefined && e.group !== 2).sort((a, b) => a.order! - b.order!)), setError);
  }, []);
  if (error) return <ErrorText error={error} />;
  return <SearchGrid items={emojis} placeholder="Buscar emoji…"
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
