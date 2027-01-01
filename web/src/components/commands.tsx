import { ProjectIcon } from "./project-icon";
import { Brain,ChartBar,ChatCircle,Command as CommandIcon,FolderSimple,GithubLogo,HardDrives,House,Kanban,Lightbulb,MagnifyingGlass,Robot,type IconProps } from "@phosphor-icons/react";
import { Icon } from "./icon";
import { useNavigate } from "@tanstack/react-router";
import { useEffect,useMemo,useRef,useState,type ComponentType } from "react";
import { repoName,type Task } from "../api/client";
import { useSearchGithub,useSearchTasks } from "../api/queries/github";
import { useMesh,useNode,useProjects,useRepositories } from "../api/queries/hooks";
import { useThreadList } from "../api/queries/threads";
import { IdeaModal } from "../features/composer/capture";
import { formatChord } from "../features/composer/dictation-shortcut";
import { indexThreads,searchThreads } from "../features/thread/thread-search";
import { events,useEmitter } from "../lib/store";
import { available,runCommand,commands as shortcutCommands,useCommand,useShortcuts } from "./shortcuts";
import { Input } from "./ui";

type Command = { id: string; group: string; label: string; icon: ComponentType<IconProps>; hint?: string; run: () => void };

const kbd = "rounded border border-slate-200 bg-slate-50 px-1 font-sans text-[0.625rem] font-medium text-slate-500 dark:border-border dark:bg-raised dark:text-muted";

// CommandPalette opens with Ctrl+K (Cmd+K on macOS), or from the magnifier of the sidebar. It is the one search of the app: commands, threads and everything else.
export function CommandPalette() {
  const [open, setOpen] = useState(false);
  const [idea, setIdea] = useState(false);
  const navigate = useNavigate();
  useEmitter(events.commandsOpen, () => setOpen(true));
  useCommand("palette", () => setOpen((o) => !o));
  // Kept from when threads had their own search box.
  useCommand("search-threads", () => setOpen(true));
  useCommand("new-idea", () => { setOpen(false); setIdea(true); });
  const get = useShortcuts();
  const go = (to: string) => () => {
    if (document.querySelector('[data-unsaved-draft="true"]')) {
      window.alert("Hay un borrador sin enviar. Envíalo o vacíalo antes de cambiar de vista.");
      return;
    }
    const [path, queryString] = to.split("?");
    const search = Object.fromEntries(new URLSearchParams(queryString ?? ""));
    void navigate({ to: path, search: search as never });
  };
  const nav = "Ir a";
  const commands: Command[] = [
    { id: "idea", group: "Crear", label: "Nueva idea", icon: Lightbulb, hint: formatChord(get("new-idea")), run: () => setIdea(true) },
    { id: "home", group: nav, label: "Inicio", icon: House, run: go("/") },
    { id: "tasks", group: nav, label: "Tareas", icon: Kanban, run: go("/tasks") },
    { id: "threads", group: nav, label: "Hilos", icon: Robot, run: go("/threads") },
    { id: "projects", group: nav, label: "Proyectos", icon: FolderSimple, run: go("/projects") },
    { id: "usage", group: nav, label: "Uso", icon: ChartBar, run: go("/usage") },
    { id: "github", group: nav, label: "GitHub", icon: GithubLogo, run: go("/github") },
    { id: "environments", group: nav, label: "Entornos", icon: HardDrives, run: go("/environments") },
    { id: "memories", group: nav, label: "Memorias", icon: Brain, run: go("/memories") },
  ];
  const contextual: Command[] = shortcutCommands.filter((c) => c.id !== "palette" && c.id !== "search-threads" && c.id !== "dictation" && c.id !== "new-idea" && available(c.id)).map((c) => ({ id: c.id, group: "Acciones", label: c.label, icon: CommandIcon, hint: formatChord(get(c.id)), run: () => { runCommand(c.id); } }));
  return (
    <>
      {open && <Palette commands={[commands[0], ...contextual, ...commands.slice(1)]} go={go} onClose={() => setOpen(false)} /> }
      {idea && <IdeaModal onClose={() => setIdea(false)} />}
    </>
  );
}

function Palette({ commands, go, onClose }: { commands: Command[]; go: (path: string) => () => void; onClose: () => void }) {
  const navigate = useNavigate();
  const [query, setQuery] = useState("");
  const previousFocus = useRef(document.activeElement instanceof HTMLElement ? document.activeElement : null);
  useEffect(() => () => { if (!document.activeElement || document.activeElement === document.body) previousFocus.current?.focus(); }, []);
  const [selected, setSelected] = useState<string>();
  const [debounced, setDebounced] = useState("");
  useEffect(() => { const timer = window.setTimeout(() => setDebounced(query.trim()), 250); return () => clearTimeout(timer); }, [query]);
  const active = !!debounced && debounced === query.trim();
  const tasks = useSearchTasks(debounced, { enabled: active, retry: false });
  const github = useSearchGithub(debounced, { enabled: active, retry: false });
  const projects = useProjects({ retry: false });
  const repos = useRepositories({ staleTime: 60_000, retry: false });
  // The sidebar already keeps both lists, so threads show up while typing, without asking the server.
  const activeThreads = useThreadList("active", { staleTime: 60_000, retry: false });
  const archivedThreads = useThreadList("archived", { staleTime: 60_000, retry: false });
  const threadIndex = useMemo(() => {
    const names = new Map((projects.data ?? []).map((p) => [p.id, p.name]));
    for (const r of repos.data ?? []) if (r.project_id && !r.archived_at) names.set(r.project_id, `${names.get(r.project_id) ?? ""} ${repoName(r.remote_url)}`);
    return indexThreads([...(activeThreads.data ?? []), ...(archivedThreads.data ?? [])], (t) => names.get(t.project_id ?? "") ?? "");
  }, [activeThreads.data, archivedThreads.data, projects.data, repos.data]);
  const threads = useMemo(() => searchThreads(threadIndex, query), [threadIndex, query]);
  const node = useNode({ enabled: !!query.trim(), retry: false });
  const mesh = useMesh({ enabled: !!query.trim(), retry: false });
  const get = useShortcuts();
  const dictation: Command[] = previousFocus.current?.matches("textarea, input, [contenteditable=true]") ? [{
    id: "dictation", group: "Acciones", label: "Dictado", icon: CommandIcon, hint: formatChord(get("dictation")), run: () => {
      const target = previousFocus.current;
      const chord = get("dictation");
      window.setTimeout(() => {
        if (!target?.isConnected) return;
        target.focus();
        target.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, code: chord.code, key: chord.code.replace(/^(Key|Digit)/, "").toLowerCase(), ctrlKey: chord.ctrl, altKey: chord.alt, shiftKey: chord.shift, metaKey: chord.meta }));
      }, 0);
    },
  }] : [];
  const list = useRef<HTMLDivElement>(null);
  const q = query.trim().toLowerCase();
  const words = q.split(/\s+/).filter(Boolean);
  const matches = (text: string) => words.every((w) => text.toLowerCase().includes(w));
  // Threads open even with an unsent draft, as from the sidebar: each thread keeps its own.
  const results: Command[] = q ? [
    ...threads.map((t) => ({ id: `thread:${t.id}`, group: "Hilos", label: t.title, hint: [projects.data?.find((p) => p.id === t.project_id)?.name, t.archived_at && "Archivado"].filter(Boolean).join(" · "), icon: ChatCircle, run: () => { void navigate({ to: "/threads/$threadId", params: { threadId: t.id } }); } })),
    ...(active ? tasks.data ?? [] : []).map((h) => ({ id: `task:${h.id}`, group: "Tareas", label: h.title, hint: (h.record as Task).project_id ? projects.data?.find((p) => p.id === (h.record as Task).project_id)?.name : "Sin proyecto", icon: Kanban, run: go(`/tasks?task=${encodeURIComponent(h.id)}`) })),
    ...(projects.data ?? []).filter((p) => matches(`${p.name} ${p.description}`)).map((p) => ({ id: `project:${p.id}`, group: "Proyectos", label: p.name, hint: p.description, icon: (props: IconProps) => <ProjectIcon project={p} {...props} />, run: go(`/projects/${encodeURIComponent(p.id)}`) })),
    ...[...(node.data ? [{ id: node.data.node.id, name: node.data.node.name, hint: "Local" }] : []), ...(mesh.data?.peers ?? []).filter((p) => !p.revoked).map((p) => ({ id: p.id, name: p.name, hint: p.connected ? "Conectado" : "Desconectado" }))].filter((n) => matches(n.name)).map((n) => ({ id: `node:${n.id}`, group: "Entornos", label: n.name, hint: n.hint, icon: HardDrives, run: go(`/environments?node=${encodeURIComponent(n.id)}`) })),
    ...(active ? github.data?.items ?? [] : []).map((h) => ({ id: `github:${h.repo}:${h.kind}:${h.number}`, group: "GitHub", label: h.title, hint: `${h.kind === "pulls" ? "PR" : "Issue"} ${h.repo} #${h.number} · ${{open: "abierta", closed: "cerrada", merged: "fusionada", draft: "borrador", not_planned: "no planificada"}[h.state] ?? h.state}`, icon: GithubLogo, run: go(`/github/${h.repo}/${h.kind}/${h.number}`) })),
  ] : [];
  const shown = [commands[0], ...dictation, ...commands.slice(1)].filter((c) => !q || matches(`${c.group} ${c.label}`)).concat(results);
  const current = shown.find((c) => c.id === selected) ?? (!selected ? shown[0] : undefined);
  const hi = current ? shown.indexOf(current) : -1;
  useEffect(() => { setSelected(undefined); }, [q]);
  useEffect(() => { if (!selected && shown[0]) setSelected(shown[0].id); }, [selected, shown]);
  useEffect(() => { list.current?.querySelector<HTMLElement>("[aria-selected=true]")?.scrollIntoView({ block: "nearest" }); }, [selected, shown.length]);

  const run = (c?: Command) => { if (!c) return; onClose(); c.run(); };
  const key = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown") { e.preventDefault(); setSelected(shown[Math.min(shown.length - 1, hi + 1)]?.id); }
    else if (e.key === "ArrowUp") { e.preventDefault(); setSelected(shown[Math.max(0, hi - 1)]?.id); }
    else if (e.key === "Enter") { e.preventDefault(); run(current); }
    else if (e.key === "Escape") onClose();
  };
  return (
    <div className="safe-area fixed inset-0 z-[60] flex items-start justify-center bg-black/40 p-2 pt-[15vh] sm:p-4 sm:pt-[15vh]" onClick={onClose}>
      <div role="dialog" aria-modal="true" aria-label="Comandos" className="notif-in w-full max-w-lg overflow-hidden rounded-lg border border-slate-200 bg-white shadow-xl dark:border-border-strong dark:bg-surface" onClick={(e) => e.stopPropagation()}>
        <div className="relative border-b border-slate-200 p-1.5 dark:border-border">
          <Icon icon={MagnifyingGlass} aria-hidden="true" className="pointer-events-none absolute left-3.5 top-1/2 size-4 -translate-y-1/2 text-slate-400 dark:text-muted" />
          <Input bare autoFocus value={query} onChange={(e) => setQuery(e.target.value)} onKeyDown={key} placeholder="Buscar hilos, comandos y más…" aria-label="Buscar hilos, comandos y más" className="py-2 pl-8 pr-2" />
        </div>
        <div ref={list} role="listbox" className="max-h-80 overflow-auto p-1">
          {shown.length === 0 && active && !tasks.isFetching && !github.isFetching && <p className="px-2 py-2 text-sm text-slate-400 dark:text-muted">Ninguna coincidencia.</p>}
          {q && (tasks.isError || activeThreads.isError || archivedThreads.isError || projects.isError || node.isError || mesh.isError) && <p className="px-2 py-1 text-xs text-danger-text">No se pudieron consultar todos los datos locales.</p>}
          {active && (github.isError || github.data?.incomplete) && <p className="px-2 py-1 text-xs text-danger-text">GitHub no pudo completar la búsqueda.</p>}
          {shown.map((c, i) => (
            <div key={c.id}>
              {c.group !== shown[i - 1]?.group && <p className="px-2 pb-1 pt-2 text-[0.6875rem] font-semibold uppercase tracking-wide text-slate-400 dark:text-muted">{c.group}</p>}
              <button type="button" role="option" aria-selected={i === hi} onMouseEnter={() => setSelected(c.id)} onClick={() => run(c)}
                className={`flex min-h-11 w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm sm:min-h-0 ${i === hi ? "bg-slate-100 dark:bg-raised" : ""}`}>
                <c.icon weight="duotone" aria-hidden="true" className="size-4 shrink-0 text-slate-400 dark:text-muted" />
                <span className="min-w-0 flex-1 truncate">{c.label}</span>
                {c.hint && <span className="text-xs text-slate-400 dark:text-muted">{c.hint}</span>}
              </button>
            </div>
          ))}
          {/* Below the list, so what is already there does not move when the slower searches end. */}
          {q && (!active || tasks.isFetching || github.isFetching) && <p className="px-2 py-1 text-xs text-slate-400 dark:text-muted">Buscando…</p>}
        </div>
        <div className="hidden items-center gap-3 border-t border-slate-200 px-3 py-1.5 text-[0.6875rem] text-slate-400 dark:text-muted dark:border-border sm:flex">
          <span><kbd className={kbd}>↑↓</kbd> moverse</span><span><kbd className={kbd}>Enter</kbd> ejecutar</span><span><kbd className={kbd}>Esc</kbd> cerrar</span>
        </div>
      </div>
    </div>
  );
}
