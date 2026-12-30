import { CaretUpDown,Check,FolderOpen,FolderSimplePlus,GithubLogo,Info,MagnifyingGlass,SquaresFour } from "@phosphor-icons/react";
import { Icon } from "./icon";
import { useNavigate } from "@tanstack/react-router";
import { useEffect,useLayoutEffect,useRef,useState,type CSSProperties,type MouseEvent as ReactMouseEvent } from "react";
import { createPortal } from "react-dom";
import { repoName,type Repository,type RepositoryLocation } from "../api/client";
import type { ProjectLocation } from "../api/types.gen";
import { useNode,useProjectLocations,useProjects,useRepositories,useRepositoryLocations } from "../api/queries/hooks";
import { useOpenFolder,useRepositoryPaths } from "../api/queries/projects";
import { formatChord } from "../features/composer/dictation-shortcut";
import { canOpenLocalFolder } from "../lib/folder-path";
import { useMobile } from "../lib/use-mobile";
import { setProject,useProject } from "../project";
import { NewProject } from "../pages/projects";
import { ContextMenu,type ContextAction } from "./context-menu";
import { ProjectIcon } from "./project-icon";
import { useCommand,useShortcuts } from "./shortcuts";
import { Input } from "./ui";

function projectQuickInfo(
  projectId: string,
  nodeId: string | undefined,
  repos: Repository[] | undefined,
  repoPaths: Record<string, string> | undefined,
  repoLocations: RepositoryLocation[] | undefined,
  projectLocations: ProjectLocation[] | undefined,
) {
  const projectRepos = (repos ?? []).filter((r) => r.project_id === projectId);
  const ghRepo = projectRepos.find((r) => r.remote_url.includes("github.com"));
  const githubUrl = ghRepo ? `https://github.com/${repoName(ghRepo.remote_url)}` : undefined;
  let folderPath: string | undefined;
  for (const r of projectRepos) {
    folderPath = repoPaths?.[r.id]
      || (nodeId ? repoLocations?.find((l) => l.repository_id === r.id && l.node_id === nodeId && !l.archived_at)?.path : undefined);
    if (folderPath) break;
  }
  if (!folderPath && nodeId) {
    folderPath = projectLocations?.find((l) => l.project_id === projectId && l.node_id === nodeId)?.path;
  }
  return { githubUrl, folderPath };
}

// ProjectSwitcher picks the global project. It looks like a sidebar link and opens a
// searchable menu; "compact" fits the phone top bar.
// folded: the sidebar is folded to icons. As it narrows the name truncates away,
// then the caret is clipped, and the icon stays in the icon column.
export function ProjectSwitcher({ compact = false, folded = false }: { compact?: boolean; folded?: boolean }) {
  const navigate = useNavigate();
  const mobile = useMobile();
  const isPhone = compact || mobile || "DoryAndroid" in window;
  const canOpenLocal = !isPhone && canOpenLocalFolder(mobile);
  const project = useProject();
  const getShortcut = useShortcuts();
  const projects = useProjects();
  const current = projects.data?.find((p) => p.id === project);
  // Forget a selection that no longer exists (archived or from another database).
  const gone = !!project && !!projects.data && !current;
  useEffect(() => { if (gone) setProject(""); }, [gone]);
  const [open, setOpen] = useState(false);
  const [ctxMenu, setCtxMenu] = useState<{ project: { id: string; name: string }; x: number; y: number } | null>(null);
  const [adding, setAdding] = useState(false);
  const [query, setQuery] = useState("");
  const [highlight, setHighlight] = useState(0);
  const [pos, setPos] = useState<CSSProperties>({});
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const needsMeta = open || !!ctxMenu;
  const node = useNode({ enabled: needsMeta });
  const repos = useRepositories({ enabled: needsMeta });
  const repoPaths = useRepositoryPaths({ enabled: needsMeta });
  const repoLocations = useRepositoryLocations({ enabled: needsMeta });
  const projectLocations = useProjectLocations({ enabled: needsMeta });
  const openFolder = useOpenFolder();
  useCommand("project", () => { if (!trigger.current?.getClientRects().length) return false; setHighlight(0); setOpen(true); });
  const name = current?.name ?? "Todos los proyectos";
  // Folded, the name is hidden: an instant tooltip to the right says which project is on.
  const [tip, setTip] = useState<CSSProperties | null>(null);
  const showTip = () => { const t = trigger.current?.getBoundingClientRect(); if (folded && t && !open) setTip({ left: t.right + 8, top: t.top + t.height / 2 }); };

  useLayoutEffect(() => {
    if (!open || !trigger.current) return;
    const t = trigger.current.getBoundingClientRect();
    // Open below the trigger when there is room, otherwise above it.
    const width = Math.min(Math.max(t.width, 260), window.innerWidth - 16);
    const left = Math.max(8, Math.min(t.left, window.innerWidth - width - 8));
    setPos(t.bottom + 320 < window.innerHeight ? { left, top: t.bottom + 4, width } : { left, bottom: window.innerHeight - t.top + 4, width });
  }, [open]);
  useEffect(() => {
    if (!open) { setQuery(""); return; }
    if (ctxMenu) return;
    const away = (e: MouseEvent) => !trigger.current?.contains(e.target as Node) && !panel.current?.contains(e.target as Node) && setOpen(false);
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") { setOpen(false); trigger.current?.focus(); } };
    document.addEventListener("mousedown", away);
    window.addEventListener("keydown", esc);
    return () => { document.removeEventListener("mousedown", away); window.removeEventListener("keydown", esc); };
  }, [open, ctxMenu]);

  const q = query.trim().toLowerCase();
  const options = [{ id: "", name: "Todos los proyectos", icon: "", color: "" }, ...(projects.data ?? [])].filter((p) => !q || p.name.toLowerCase().includes(q));
  const pick = (id: string) => { setProject(id); setOpen(false); trigger.current?.focus(); };
  const openContextMenu = (e: ReactMouseEvent, p: { id: string; name: string }) => {
    if (isPhone) return;
    e.preventDefault();
    setCtxMenu({ project: p, x: e.clientX, y: e.clientY });
  };
  const ctxActions = ctxMenu ? (() => {
    const { githubUrl, folderPath } = projectQuickInfo(
      ctxMenu.project.id,
      node.data?.node.id,
      repos.data,
      repoPaths.data,
      repoLocations.data,
      projectLocations.data,
    );
    const actions: ContextAction[] = [
      {
        label: "Detalles",
        icon: <Icon icon={Info} className="size-4" />,
        run: () => { setOpen(false); navigate({ to: "/projects/$id", params: { id: ctxMenu.project.id } }); },
      },
    ];
    if (githubUrl) {
      actions.push({
        label: "Abrir en GitHub",
        icon: <Icon icon={GithubLogo} className="size-4" />,
        run: () => { setOpen(false); window.open(githubUrl, "_blank", "noreferrer"); },
      });
    }
    if (canOpenLocal && folderPath) {
      actions.push({
        label: "Abrir carpeta",
        icon: <Icon icon={FolderOpen} className="size-4" />,
        run: () => { setOpen(false); openFolder.mutate({ node: "local", path: folderPath }); },
      });
    }
    return actions;
  })() : null;

  const button = (
    <button ref={trigger} type="button" aria-haspopup="listbox" aria-expanded={open} onClick={() => { setTip(null); setOpen(!open); }}
      onContextMenu={!isPhone && current ? (e) => openContextMenu(e, current) : undefined}
      title={folded ? undefined : `Cambiar de proyecto (${formatChord(getShortcut("project"))})`}
      onMouseEnter={showTip} onMouseLeave={() => setTip(null)} onFocus={showTip} onBlur={() => setTip(null)}
      className={`flex items-center overflow-hidden rounded-lg text-left text-sm font-medium transition-colors ${folded ? "size-10 justify-center text-slate-500 hover:bg-slate-200/70 hover:text-slate-900 dark:text-zinc-500 dark:hover:bg-raised dark:hover:text-text" : `w-full text-slate-800 hover:bg-slate-200 dark:text-text dark:hover:bg-raised ${compact ? "min-h-11 px-2" : "h-8 px-[0.4375rem]"}`} ${open ? "bg-slate-200 dark:bg-hover dark:text-white" : ""}`}>
      {current ? <ProjectIcon project={current} className={folded ? "size-6" : "mr-2.5 size-[1.125rem]"} /> : <Icon icon={SquaresFour} aria-hidden="true" className={folded ? "size-6 shrink-0" : "mr-2.5 size-[1.125rem] shrink-0 opacity-80"} />}
      {!folded && <>
        <span className="min-w-0 flex-1 truncate">{name}</span>
        <Icon icon={CaretUpDown} aria-hidden="true" className="size-4 shrink-0 text-slate-400 dark:text-muted" />
      </>}
    </button>
  );

  return (
    <>
      {button}
      {tip && folded && !open && createPortal(
        <div role="tooltip" style={tip} className="notif-in pointer-events-none fixed z-[100] -translate-y-1/2 whitespace-nowrap rounded-md bg-slate-900 px-2.5 py-1.5 text-xs text-white shadow-lg dark:bg-raised dark:text-text">
          <div className="text-[0.625rem] uppercase tracking-wide opacity-60">Proyecto</div>
          <div className="font-medium">{name}</div>
        </div>,
        document.body,
      )}
      {open && createPortal(
        <div ref={panel} style={pos} className="notif-in fixed z-[100] overflow-hidden rounded-lg border border-slate-200 bg-white shadow-xl dark:border-border dark:bg-surface">
          <div className="flex items-center gap-1 border-b border-slate-200 p-1.5 dark:border-border">
            <div className="relative min-w-0 flex-1">
              <Icon icon={MagnifyingGlass} aria-hidden="true" className="pointer-events-none absolute left-2 top-1/2 size-4 -translate-y-1/2 text-slate-400 dark:text-muted" />
              <Input bare autoFocus value={query} onChange={(e) => { setQuery(e.target.value); setHighlight(0); }} onKeyDown={(e) => { if (e.key === "ArrowDown") { e.preventDefault(); setHighlight((i) => Math.min(i + 1, options.length - 1)); } else if (e.key === "ArrowUp") { e.preventDefault(); setHighlight((i) => Math.max(i - 1, 0)); } else if (e.key === "Enter" && options[highlight]) { e.preventDefault(); pick(options[highlight].id); } }} placeholder="Buscar proyecto…" aria-label="Buscar proyecto" className="py-1.5 pl-8 pr-2" />
            </div>
            <button type="button" onClick={() => { setOpen(false); setAdding(true); }} title="Nuevo proyecto" aria-label="Nuevo proyecto"
              className="grid size-8 shrink-0 place-items-center rounded-lg text-slate-600 hover:bg-slate-100 dark:text-text-secondary dark:hover:bg-raised">
              <Icon icon={FolderSimplePlus} className="size-4" />
            </button>
          </div>
          <div role="listbox" className="max-h-72 overflow-auto p-1">
            {options.map((p, i) => (
              <button key={p.id || "all"} type="button" role="option" aria-selected={p.id === project} onClick={() => pick(p.id)}
                onContextMenu={!isPhone && p.id ? (e) => openContextMenu(e, p) : undefined}
                className={`flex min-h-11 w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-slate-100 sm:min-h-0 dark:hover:bg-raised ${i === highlight ? "bg-slate-100 dark:bg-raised" : ""}`}>
                {p.id ? <ProjectIcon project={p} /> : <Icon icon={SquaresFour} aria-hidden="true" className="size-4 shrink-0 text-slate-400 dark:text-muted" />}
                <span className={`min-w-0 flex-1 truncate ${p.id === project ? "font-medium text-blue-700 dark:text-accent-text" : ""}`}>{p.name}</span>
                {p.id === project && <Icon icon={Check} aria-hidden="true" className="size-4 shrink-0 text-blue-700 dark:text-accent-text" />}
              </button>
            ))}
            {options.length === 0 && <p className="px-2 py-2 text-sm text-slate-400 dark:text-muted">Ningún proyecto coincide.</p>}
          </div>
        </div>,
        document.body,
      )}
      {ctxMenu && ctxActions && (
        <ContextMenu
          x={ctxMenu.x}
          y={ctxMenu.y}
          label={`Acciones de ${ctxMenu.project.name}`}
          actions={ctxActions}
          onClose={() => setCtxMenu(null)}
        />
      )}
      {adding && <NewProject onClose={() => setAdding(false)} />}
    </>
  );
}
