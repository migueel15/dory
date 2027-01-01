import {
  AppleLogo, Briefcase, Cloud, Code, Cpu, Database, Desktop, Flask, GameController, Globe, HardDrives,
  House, Laptop, Lightning, LinuxLogo, Planet, Rocket, Terminal, WindowsLogo, type Icon as PhosphorIcon,
} from "@phosphor-icons/react";
import { useAnchor } from "../lib/anchor";
import { Icon } from "./icon";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useState, type ReactNode, useRef } from "react";
import { qk } from "../api/queries/keys";
import { useSetNodeIcon } from "../api/queries/settings";
import { useOutside } from "../features/composer/model-picker";
import { usePhosphor } from "./project-icon";
import { ErrorText } from "./ui";

// The built-in icons an environment can take; the id is what the node stores.
// Nodes can also store general project icons ("ph:<Name>" or "emoji:<glyph>").
export const ENV_ICONS: Record<string, PhosphorIcon> = {
  laptop: Laptop, desktop: Desktop, server: HardDrives, cloud: Cloud, terminal: Terminal, house: House,
  briefcase: Briefcase, cpu: Cpu, database: Database, globe: Globe, rocket: Rocket, flask: Flask,
  game: GameController, code: Code, lightning: Lightning, planet: Planet,
};

// osIcon stands in for an environment that has not picked an icon yet.
export const osIcon = (os = "") => (os === "darwin" ? AppleLogo : os === "windows" ? WindowsLogo : os === "linux" ? LinuxLogo : Desktop);

export const envIcon = (icon?: string, os?: string) => (icon && ENV_ICONS[icon]) || osIcon(os);

// EnvIcon draws an environment with its name as the tooltip.
export function EnvIcon({ icon, os, name, className = "size-3.5" }: { icon?: string; os?: string; name: string; className?: string }) {
  const named = Boolean(icon?.startsWith("ph:"));
  const ph = usePhosphor(named);
  const emoji = icon?.startsWith("emoji:") ? icon.slice(6) : "";
  if (emoji) {
    return (
      <span title={name} aria-label={name} className="inline-grid place-items-center">
        <svg viewBox="0 0 24 24" aria-hidden="true" className={className}>
          <text x="12" y="12.5" textAnchor="middle" dominantBaseline="central" fontSize="19">{emoji}</text>
        </svg>
      </span>
    );
  }
  const I = (named && icon ? ph?.[icon.slice(3)] : undefined) ?? envIcon(icon, os);
  return <span title={name} aria-label={name} className="inline-grid place-items-center"><Icon icon={I} className={className} /></span>;
}

const TABS = { icons: "Iconos", emojis: "Emojis" };
type Tab = keyof typeof TABS;
const PAGE = 120;
const plain = (s: string) => s.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
const cell = "grid size-9 place-items-center justify-self-center rounded-md hover:bg-slate-100 aria-pressed:bg-slate-200 dark:hover:bg-raised dark:aria-pressed:bg-raised";

// Built-in env icons shown first in the Icons tab for quick access.
const FEATURED_PHOSPHOR = [
  "Laptop", "Desktop", "HardDrives", "Cloud", "Terminal", "House", "Briefcase", "Cpu",
  "Database", "Globe", "Rocket", "Flask", "GameController", "Code", "Lightning", "Planet",
];
const ENV_TO_PHOSPHOR: Record<string, string> = {
  laptop: "Laptop", desktop: "Desktop", server: "HardDrives", cloud: "Cloud", terminal: "Terminal", house: "House",
  briefcase: "Briefcase", cpu: "Cpu", database: "Database", globe: "Globe", rocket: "Rocket", flask: "Flask",
  game: "GameController", code: "Code", lightning: "Lightning", planet: "Planet",
};

// EnvIconPicker changes the icon of a node; calls for a peer reach it through the mesh.
export function EnvIconPicker({ node, icon, os, name }: { node: string; icon?: string; os?: string; name: string }) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const box = useOutside(open, () => setOpen(false));
  // A peer's icon reaches this node with the next mesh sync, so the choice
  // shows at once and holds until the node reports it.
  const [chosen, setChosen] = useState<string>();
  useEffect(() => { if (chosen && chosen === icon) setChosen(undefined); }, [icon, chosen]);
  const save = useSetNodeIcon(node, {
    onMutate: (id) => { setChosen(id); setOpen(false); },
    onError: () => { setChosen(undefined); setOpen(true); },
    onSuccess: () => { qc.invalidateQueries({ queryKey: qk.node() }); qc.invalidateQueries({ queryKey: qk.mesh() }); },
  });
  const shown = chosen ?? icon;
  const panel = useRef<HTMLDivElement>(null);
  useAnchor({ open, trigger: box, panel, at: "bottom-right", gap: 4 });
  const [tab, setTab] = useState<Tab>("icons");
  const toggle = () => {
    if (!open) {
      setTab(shown?.startsWith("emoji:") ? "emojis" : "icons");
    }
    setOpen(!open);
  };
  const pick = (id: string) => { if (!save.isPending) save.mutate(id); };

  return (
    <span ref={box} className="relative" onKeyDown={(e) => { if (e.key === "Escape") setOpen(false); }}>
      <button type="button" onClick={toggle} aria-expanded={open} title={`Cambiar el icono de ${name}`} aria-label={`Cambiar el icono de ${name}`}
        className="grid size-8 place-items-center rounded-md hover:bg-slate-100 dark:hover:bg-raised">
        <EnvIcon icon={shown} os={os} name={name} className="size-5" />
      </button>
      {open && (
        <div ref={panel} className="popup notif-in fixed z-30 w-80 max-w-[calc(100vw-1rem)] overflow-y-auto space-y-2 p-2.5">
          <div role="tablist" className="flex gap-1">
            {(Object.keys(TABS) as Tab[]).map((id) => (
              <button key={id} type="button" role="tab" aria-selected={id === tab} onClick={() => setTab(id)}
                className="flex-1 rounded-md px-2 py-1.5 text-xs text-slate-500 hover:bg-slate-100 aria-selected:bg-slate-200 aria-selected:font-medium aria-selected:text-slate-900 dark:text-muted dark:hover:bg-raised dark:aria-selected:bg-raised dark:aria-selected:text-white">
                {TABS[id]}
              </button>
            ))}
          </div>
          {tab === "icons" && <EnvPhosphorTab value={shown ?? ""} onPick={pick} />}
          {tab === "emojis" && <EnvEmojiTab value={shown ?? ""} onPick={pick} />}
          <ErrorText error={save.error} />
        </div>
      )}
    </span>
  );
}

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
        className="w-full rounded-md border-0 bg-slate-100 px-2.5 py-1.5 text-sm text-slate-900 placeholder:text-slate-400 !outline-none focus:ring-0 dark:bg-raised dark:text-text dark:placeholder:text-muted"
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

function EnvPhosphorTab({ value, onPick }: { value: string; onPick: (icon: string) => void }) {
  const icons = usePhosphor(true);
  const featured = new Set(FEATURED_PHOSPHOR);
  const ordered = icons
    ? [...FEATURED_PHOSPHOR.filter((n) => n in icons), ...Object.keys(icons).filter((n) => !featured.has(n))]
    : undefined;
  const activeName = value.startsWith("ph:") ? value.slice(3) : ENV_TO_PHOSPHOR[value];
  return (
    <SearchGrid
      items={ordered}
      placeholder="Buscar icono…"
      matches={(name, q) => name.toLowerCase().includes(q.replace(/[\s-]+/g, ""))}
      render={(name) => {
        const I = icons?.[name];
        return (
          <button key={name} type="button" onClick={() => onPick(`ph:${name}`)} title={name} aria-label={name} aria-pressed={activeName === name} className={cell}>
            {I && <Icon icon={I} className="size-5" aria-hidden="true" />}
          </button>
        );
      }}
    />
  );
}

type Emoji = { unicode: string; label: string; tags?: string[]; group?: number; order?: number };

function EnvEmojiTab({ value, onPick }: { value: string; onPick: (icon: string) => void }) {
  const [emojis, setEmojis] = useState<Emoji[]>();
  const [error, setError] = useState<Error>();
  useEffect(() => {
    import("emojibase-data/es/compact.json").then(
      (m) => setEmojis((m.default as Emoji[]).filter((e) => e.group !== undefined && e.group !== 2).sort((a, b) => a.order! - b.order!)),
      setError,
    );
  }, []);
  if (error) return <ErrorText error={error} />;
  return (
    <SearchGrid
      items={emojis}
      placeholder="Buscar emoji…"
      matches={(e, q) => e.unicode === q || plain([e.label, ...(e.tags ?? [])].join(" ")).includes(q)}
      render={(e) => (
        <button key={e.unicode} type="button" onClick={() => onPick(`emoji:${e.unicode}`)} title={e.label} aria-label={e.label} aria-pressed={value === `emoji:${e.unicode}`} className={`${cell} text-xl`}>
          {e.unicode}
        </button>
      )}
    />
  );
}
