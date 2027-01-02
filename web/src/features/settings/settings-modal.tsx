import { useCallback, useEffect, useRef, useState, type ComponentType } from "react";
import { createPortal } from "react-dom";
import { useRouterState } from "@tanstack/react-router";
import { CaretLeft, CaretRight, X } from "@phosphor-icons/react";
import { Icon } from "../../components/icon";
import { MaintenanceSettings } from "./settings-maintenance";
import { ProvidersSettings } from "./settings-providers";
import { ImageGenerationSettings } from "./settings-images";
import { DictationSettings } from "./settings-dictation";
import { ShortcutsSettings } from "./settings-shortcuts";
import { AppearanceSettings } from "./settings-appearance";
import { BrowserSettings } from "./settings-browser";
import { IdeasSettings } from "./settings-ideas";
import { GithubSettings } from "./settings-github";
import { NoticesSettings } from "./settings-notices";
import { TaskSettings } from "./settings-tasks";
import { ConnectionsSettings } from "./settings-connections";
import { ThreadsSettings } from "./settings-threads";
import { SourceControlSettings } from "./settings-source-control";
import { WorktreesSettings } from "./settings-worktrees";
import { SETTINGS, SETTINGS_OPTIONS, type SettingsSection } from "./settings-index";
import { ProjectsSettings } from "./settings-projects";
import { RelaySettings } from "./settings-relay";
import { AutomationSettings } from "./settings-automations";
import { events, useEmitter, type SettingsTarget } from "../../lib/store";
import { SettingsErrorBoundary } from "./settings-error-boundary";
import { ALL_NODES, type SectionProps } from "./settings-node";
import { useNodes } from "../composer/launch-picker";
import { iconButton, SearchInput, Select } from "../../components/ui";
import { Memories } from "../../pages/crud";
import { Skills } from "../../pages/skills";
import { Instructions } from "../../pages/instructions";
import { Connectors } from "../../pages/connectors";

// COMPONENTS draws each section of settings-index.ts. A section receives the
// selected node ("all" or a node id).
const COMPONENTS: Record<string, ComponentType<SectionProps>> = {
  appearance: AppearanceSettings,
  shortcuts: ShortcutsSettings,
  dictation: DictationSettings,
  notices: NoticesSettings,
  browser: BrowserSettings,
  connections: ConnectionsSettings,
  relay: RelaySettings,
  maintenance: MaintenanceSettings,
  providers: ProvidersSettings,
  images: ImageGenerationSettings,
  threads: ThreadsSettings,
  automations: AutomationSettings,
  skills: Skills,
  instructions: Instructions,
  connectors: Connectors,
  memories: Memories,
  projects: ProjectsSettings,
  "source-control": SourceControlSettings,
  worktrees: WorktreesSettings,
  github: GithubSettings,
  tasks: TaskSettings,
  ideas: IdeasSettings,
};
const SECTIONS = SETTINGS.flatMap((g) => g.sections);

const fold = (t: string) => t.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();

type Hit = { section: SettingsSection; group: string; option?: string };

// search matches the query against group titles, section labels and options.
function search(q: string): Hit[] {
  const words = fold(q).split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const has = (t: string) => { const f = fold(t); return words.every((w) => f.includes(w)); };
  const hits: Hit[] = [];
  for (const g of SETTINGS) for (const s of g.sections) {
    const prefix = `${g.title} ${s.label}`;
    const sectionHit = has(prefix);
    if (sectionHit) hits.push({ section: s, group: g.title });
    for (const o of SETTINGS_OPTIONS[s.id] ?? []) {
      if (sectionHit && fold(o) === fold(s.label)) continue;
      if (has(`${prefix} ${o}`)) hits.push({ section: s, group: g.title, option: o });
    }
  }
  return hits;
}

// highlight scrolls to the first element of the section body whose own text
// contains the option and flashes it.
function highlight(root: HTMLElement | null, option: string) {
  if (!root) return;
  const want = fold(option);
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (!fold(n.textContent ?? "").includes(want)) continue;
    const el = (n.parentElement?.closest("label, li, section > div, div.flex") ?? n.parentElement) as HTMLElement | null;
    if (!el) return;
    el.scrollIntoView({ block: "center", behavior: "smooth" });
    el.classList.add("settings-hit");
    setTimeout(() => el.classList.remove("settings-hit"), 1600);
    return;
  }
}

const MD_QUERY = "(max-width: 767px)";

function useBelowMd() {
  const [belowMd, setBelowMd] = useState(() => typeof window !== "undefined" && window.matchMedia(MD_QUERY).matches);
  useEffect(() => {
    const mql = window.matchMedia(MD_QUERY);
    const onChange = () => setBelowMd(mql.matches);
    onChange();
    mql.addEventListener("change", onChange);
    return () => mql.removeEventListener("change", onChange);
  }, []);
  return belowMd;
}

// SettingsModal covers most of the screen over a dimmed background. A click
// outside it or Escape closes it. It renders on the body, so no ancestor of
// the button that opens it can clip or position it.
export function SettingsModal({ onClose, initial }: { onClose: () => void; initial?: SettingsTarget }) {
  const belowMd = useBelowMd();
  const [active, setActive] = useState<string | null>(() =>
    initial ? initial.section : typeof window !== "undefined" && window.matchMedia(MD_QUERY).matches ? null : SECTIONS[0].id
  );
  const [node, setNode] = useState(ALL_NODES);
  const nodes = useNodes();
  const [query, setQuery] = useState("");
  const hits = search(query);
  const body = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const navRef = useRef<HTMLElement>(null);
  const navButtons = () => Array.from(navRef.current?.querySelectorAll<HTMLButtonElement>("button") ?? []);
  const [target, setTarget] = useState<string | null>(initial?.option ?? null);
  const pushedRef = useRef(0);
  const closingRef = useRef(false);

  const handleClose = useCallback(() => {
    if (closingRef.current) return;
    closingRef.current = true;
    const n = pushedRef.current;
    pushedRef.current = 0;
    if (n > 0) window.history.go(-n);
    onClose();
  }, [onClose]);

  const selectSection = useCallback((id: string) => {
    if (belowMd && active === null && !closingRef.current) {
      window.history.pushState({ __dorySettings: "section", id }, "");
      pushedRef.current += 1;
    }
    setActive(id);
  }, [belowMd, active]);

  useEmitter(events.openSettings, ({ section, option }) => { selectSection(section); setTarget(option ?? null); });

  const goBack = useCallback(() => {
    if (pushedRef.current > 1) {
      window.history.back();
    } else {
      setActive(null);
    }
  }, []);

  // Push a history entry on open so the system/browser Back button navigates
  // section -> list -> close without leaving the current page.
  useEffect(() => {
    if (pushedRef.current === 0 && !closingRef.current) {
      window.history.pushState({ __dorySettings: "list" }, "");
      pushedRef.current = 1;
    }
    const onPop = () => {
      if (closingRef.current) return;
      if (pushedRef.current > 1) {
        pushedRef.current -= 1;
        setActive(null);
      } else if (pushedRef.current === 1) {
        pushedRef.current = 0;
        closingRef.current = true;
        onClose();
      }
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, [onClose]);

  // After opening a hit, wait for the section to render (some load data) and point at the option.
  useEffect(() => {
    if (!target) return;
    let tries = 0;
    const id = setInterval(() => {
      const found = body.current && fold(body.current.textContent ?? "").includes(fold(target));
      if (found || ++tries > 20) { clearInterval(id); if (found) highlight(body.current, target); setTarget(null); }
    }, 100);
    return () => clearInterval(id);
  }, [target, active]);
  const open = (h: Hit) => { selectSection(h.section.id); setQuery(""); if (h.option) setTarget(h.option); };
  // Following a link inside a section (a project, say) leaves the modal without unwinding history.
  const path = useRouterState({ select: (r) => r.location.pathname });
  const first = useRef(path);
  useEffect(() => {
    if (path !== first.current) {
      closingRef.current = true;
      pushedRef.current = 0;
      onClose();
    }
  }, [path, onClose]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") { handleClose(); return; }
      if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === "f") {
        e.preventDefault();
        searchRef.current?.focus();
        searchRef.current?.select();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [handleClose]);
  const section = SECTIONS.find((s) => s.id === active) ?? SECTIONS[0];
  const Body = COMPONENTS[section.id];
  const showListOnMobile = active === null;
  return createPortal(
    <div className="md:safe-area fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-0 md:p-6" onClick={handleClose}>
      <div role="dialog" aria-modal="true" aria-label="Ajustes" onClick={(e) => e.stopPropagation()}
        className="max-md:safe-area flex h-full w-full flex-col overflow-hidden bg-slate-50 dark:bg-canvas md:max-h-[56rem] md:max-w-6xl md:flex-row md:rounded-xl md:border md:border-slate-200 md:shadow-xl md:dark:border-border-strong">
        <div className={`${showListOnMobile ? "flex min-h-0 flex-1" : "hidden"} sidebar-tones flex-col bg-white dark:bg-surface md:flex md:w-60 md:flex-none md:shrink-0 md:border-r md:border-slate-200 md:dark:border-border`}>
          <header className="flex items-center justify-between border-b border-slate-200 px-4 py-3 dark:border-border md:hidden">
            <span className="text-base font-semibold">Ajustes</span>
            <button type="button" title="Cerrar" aria-label="Cerrar" onClick={handleClose} className={iconButton}>
              <Icon icon={X} className="size-4" aria-hidden="true" />
            </button>
          </header>
          <div className="shrink-0 p-3 pb-2">
            <SearchInput ref={searchRef} value={query} onChange={(e) => setQuery(e.target.value)} onClear={() => setQuery("")} placeholder="Buscar ajustes" aria-label="Buscar ajustes"
              className="[&_input]:focus:border-slate-300 dark:[&_input]:focus:border-border-strong"
              onKeyDown={(e) => {
                if (e.key === "Enter" && hits[0]) { open(hits[0]); return; }
                if (e.key === "Escape" && query) { e.stopPropagation(); setQuery(""); return; }
                if (e.key === "ArrowDown") { e.preventDefault(); navButtons()[0]?.focus(); return; }
                if (e.key === "ArrowUp") { e.preventDefault(); const bs = navButtons(); bs[bs.length - 1]?.focus(); }
              }} />
          </div>
          <nav ref={navRef} aria-label="Secciones de ajustes" className="flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto px-3 pb-3"
            onKeyDown={(e) => {
              if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
              const bs = navButtons();
              const i = bs.indexOf(document.activeElement as HTMLButtonElement);
              if (i < 0) return;
              e.preventDefault();
              if (e.key === "ArrowDown") bs[Math.min(bs.length - 1, i + 1)]?.focus();
              else if (i === 0) searchRef.current?.focus();
              else bs[i - 1]?.focus();
            }}>
            {query.trim() ? (
              <div className="flex flex-col gap-1" role="list" aria-label="Resultados">
                {hits.length === 0 && <span className="px-3 py-2 text-sm text-slate-500 dark:text-muted">Sin resultados</span>}
                {SETTINGS.map((g) => ({
                  title: g.title,
                  sections: g.sections
                    .map((s) => ({ section: s, options: hits.filter((h) => h.section.id === s.id && h.option).map((h) => h.option!), matched: hits.some((h) => h.section.id === s.id) }))
                    .filter((s) => s.matched),
                }))
                  .filter((g) => g.sections.length > 0)
                  .map((g, gi) => (
                    <div key={g.title} className="flex flex-col gap-0.5">
                      <span className={`px-3 pb-1 text-xs font-medium text-slate-500 dark:text-muted ${gi === 0 ? "pt-2" : "pt-3"}`}>{g.title}</span>
                      {g.sections.map(({ section: s, options }) => {
                        const SectionIcon = s.icon;
                        return (
                          <div key={s.id} className="flex flex-col gap-0.5">
                            <button type="button" role="listitem" onClick={() => open({ section: s, group: g.title })}
                              className="flex min-h-11 w-full min-w-0 shrink-0 items-center gap-2.5 rounded-md px-3 py-1.5 text-left text-sm font-medium text-slate-900 hover:bg-slate-100 focus:bg-slate-100 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent-mark dark:text-text dark:hover:bg-raised dark:hover:text-white dark:focus:bg-raised dark:focus:text-white md:min-h-8 md:gap-2">
                              <Icon icon={SectionIcon} className="size-4 shrink-0 text-slate-500 dark:text-muted" aria-hidden="true" />
                              <span className="min-w-0 flex-1 whitespace-normal break-words">{s.label}</span>
                              <Icon icon={CaretRight} className="ml-auto size-4 shrink-0 text-slate-500 dark:text-muted md:hidden" aria-hidden="true" />
                            </button>
                            {options.length > 0 && (
                              <div className="ml-5 flex flex-col gap-0.5 border-l border-slate-200 pl-2 dark:border-border">
                                {options.map((opt, i) => (
                                  <button key={`${s.id}-${opt}-${i}`} type="button" role="listitem" onClick={() => open({ section: s, group: g.title, option: opt })}
                                    className="flex min-h-11 w-full min-w-0 shrink-0 items-center rounded-md px-2.5 py-1.5 text-left text-sm leading-snug text-slate-600 hover:bg-slate-100 hover:text-slate-900 focus:bg-slate-100 focus:text-slate-900 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent-mark dark:text-text-secondary dark:hover:bg-raised dark:hover:text-white dark:focus:bg-raised dark:focus:text-white md:min-h-7">
                                    <span className="min-w-0 flex-1 whitespace-normal break-words">{opt}</span>
                                  </button>
                                ))}
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  ))}
              </div>
            ) : SETTINGS.map((g, gi) => (
              <div key={g.title} className="flex flex-col gap-0.5">
                <span className={`px-3 pb-1 text-xs font-medium text-slate-500 dark:text-muted ${gi === 0 ? "pt-2" : "pt-3"}`}>{g.title}</span>
                {g.sections.map(({ id, label, icon: SectionIcon }) => (
                  <button key={id} type="button" onClick={() => selectSection(id)} aria-current={id === section.id ? "page" : undefined}
                    className={`flex min-h-11 items-center gap-2.5 whitespace-nowrap rounded-md px-3 py-1.5 text-sm focus:bg-slate-100 focus:text-slate-900 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent-mark dark:focus:bg-raised dark:focus:text-white md:min-h-8 md:gap-2 ${id === section.id ? "md:bg-slate-100 md:font-medium md:text-slate-900 md:dark:bg-hover md:dark:text-white" : "text-slate-700 hover:bg-slate-100 hover:text-slate-900 dark:text-text dark:hover:bg-raised dark:hover:text-white md:text-slate-600 md:dark:text-text-secondary"}`}>
                    <Icon icon={SectionIcon} className="size-4 shrink-0 text-slate-500 dark:text-muted" aria-hidden="true" />
                    <span className="truncate">{label}</span>
                    <Icon icon={CaretRight} className="ml-auto size-4 shrink-0 text-slate-500 dark:text-muted md:hidden" aria-hidden="true" />
                  </button>
                ))}
              </div>
            ))}
          </nav>
        </div>
        <div className={`${showListOnMobile ? "hidden md:flex" : "flex"} min-h-0 min-w-0 flex-1 flex-col bg-slate-50 dark:bg-canvas`}>
          <header className="flex flex-col border-b border-slate-200 text-sm dark:border-border md:flex-row md:items-center md:gap-2 md:px-5 md:py-3">
            <div className="flex items-center gap-2 px-3 py-2.5 md:contents">
              <button type="button" title="Volver" aria-label="Volver" onClick={goBack}
                className={`${iconButton} md:hidden`}>
                <Icon icon={CaretLeft} className="size-4" aria-hidden="true" />
              </button>
              <span className="hidden text-slate-500 dark:text-muted md:inline">Ajustes</span>
              <span className="hidden text-slate-500 dark:text-muted md:inline">/</span>
              <span className="min-w-0 truncate text-base font-semibold text-slate-900 dark:text-text md:text-sm">{section.label}</span>
              <button type="button" title="Cerrar" aria-label="Cerrar" onClick={handleClose}
                className={`ml-auto ${iconButton} md:order-last ${section.perNode === false ? "" : "md:ml-0"}`}>
                <Icon icon={X} className="size-4" aria-hidden="true" />
              </button>
            </div>
            {section.perNode !== false && (
              <div className="border-t border-slate-200 px-4 py-2 dark:border-border md:ml-auto md:border-t-0 md:p-0">
                <Select plain className="w-full md:w-auto" value={node} onChange={setNode} options={[{ value: ALL_NODES, label: "Todos los nodos" }, ...nodes]} />
              </div>
            )}
          </header>
          <div className="min-h-0 flex-1 overflow-auto p-4 md:p-8">
            <div ref={body} className="mx-auto max-w-4xl">{(!belowMd || active !== null) && <SettingsErrorBoundary key={`${section.id}:${node}`}><Body node={node} /></SettingsErrorBoundary>}</div>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
