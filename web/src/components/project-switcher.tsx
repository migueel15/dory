import { CaretUpDown,Check,FolderOpen,FolderSimplePlus,FunnelSimple,GithubLogo,Info,MagnifyingGlass,X } from "@phosphor-icons/react";
import { useAnchor } from "../lib/anchor";
import { Icon } from "./icon";
import { useNavigate } from "@tanstack/react-router";
import { useEffect,useRef,useState,type CSSProperties,type MouseEvent as ReactMouseEvent } from "react";
import { createPortal } from "react-dom";
import { repoName,type Repository,type RepositoryLocation } from "../api/client";
import type { ProjectLocation } from "../api/types.gen";
import { useNode,useProjectLocations,useRepositories,useRepositoryLocations } from "../api/queries/hooks";
import { useOpenFolder,useRepositoryPaths } from "../api/queries/projects";
import { formatChord } from "../features/composer/dictation-shortcut";
import { canOpenLocalFolder } from "../lib/folder-path";
import { useMobile } from "../lib/use-mobile";
import { setProject,useProject,useProjectList } from "../project";
import { NewProject } from "../pages/projects";
import { ContextMenu,type ContextAction } from "./context-menu";
import { ProjectIcon } from "./project-icon";
import { useCommand,useShortcuts } from "./shortcuts";
import { Input,optionSelected } from "./ui";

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

// ProjectSwitcher filters the whole interface by project with a searchable
// menu. It is a field at the bottom of the sidebar, and "folded" leaves only
// its icon.
export function ProjectSwitcher({ folded = false }: { folded?: boolean }) {
  const navigate = useNavigate();
  const mobile = useMobile();
  const isPhone = mobile || "DoryAndroid" in window;
  const canOpenLocal = !isPhone && canOpenLocalFolder(mobile);
  const project = useProject();
  const getShortcut = useShortcuts();
  const projects = useProjectList();
  const current = projects?.find((p) => p.id === project);
  // Forget a selection that no longer exists (archived or from another database).
  const gone = !!project && !!projects && !current;
  useEffect(() => { if (gone) setProject(""); }, [gone]);
  const [open, setOpen] = useState(false);
  const [ctxMenu, setCtxMenu] = useState<{ project: { id: string; name: string }; x: number; y: number } | null>(null);
  const [adding, setAdding] = useState(false);
  const [query, setQuery] = useState("");
  const [highlight, setHighlight] = useState(0);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const needsMeta = open || !!ctxMenu;
  const node = useNode({ enabled: needsMeta });
  const repos = useRepositories({ enabled: needsMeta });
  const repoPaths = useRepositoryPaths({ enabled: needsMeta });
  const repoLocations = useRepositoryLocations({ enabled: needsMeta });
  const projectLocations = useProjectLocations({ enabled: needsMeta });
  const openFolder = useOpenFolder();
  // It opens on the project in use, so the arrows start from there.
  const show = () => { setHighlight(1 + (projects?.findIndex((p) => p.id === project) ?? -1)); setOpen(true); };
  useCommand("project", () => { if (!trigger.current?.getClientRects().length) return false; show(); });
  const name = current?.name ?? "Todos los proyectos";
  // Folded, the name is hidden: an instant tooltip to the right says which project is on.
  const [tip, setTip] = useState<CSSProperties | null>(null);
  const showTip = () => { const t = trigger.current?.getBoundingClientRect(); if (folded && t && !open) setTip({ left: t.right + 8, top: t.top + t.height / 2 }); };

  // It continues the field upwards, with the search next to it, so typing does
  // not move the search. Folded there is no field: it opens beside its icon.
  useAnchor({ open, trigger, panel, at: folded ? "right-up" : "top-right", gap: folded ? 12 : 4, minWidth: 260 });
  useEffect(() => { if (open) panel.current?.querySelector("[data-highlight]")?.scrollIntoView({ block: "nearest" }); }, [open, highlight]);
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
  const options = [{ id: "", name: "Todos los proyectos", icon: "", color: "" }, ...(projects ?? [])].filter((p) => !q || p.name.toLowerCase().includes(q));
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

  const row = "flex h-11 w-full items-center gap-[0.4375rem] rounded-lg pr-3 text-left font-medium sm:h-10";
  const rowHover = "hover:bg-slate-100 dark:hover:bg-raised";
  const rowIcon = "grid w-[2.125rem] shrink-0 place-items-center";
  // With a project on, the sidebar field offers to remove the filter in the place of its caret.
  const clearable = !folded && !!current;
  const button = (
    <button ref={trigger} type="button" aria-haspopup="listbox" aria-expanded={open} onClick={() => { setTip(null); if (open) setOpen(false); else show(); }}
      onContextMenu={!isPhone && current ? (e) => openContextMenu(e, current) : undefined}
      aria-label={`Filtrar por proyecto: ${name}`}
      title={folded ? undefined : `Filtrar por proyecto (${formatChord(getShortcut("project"))})`}
      onMouseEnter={showTip} onMouseLeave={() => setTip(null)} onFocus={showTip} onBlur={() => setTip(null)}
      className={`flex w-full items-center overflow-hidden rounded-lg text-left text-sm font-medium transition-colors h-10 hover:bg-slate-200/70 dark:hover:bg-hover ${current ? "text-slate-900 dark:text-text" : "text-slate-500 hover:text-slate-900 dark:text-muted dark:hover:text-text"} ${folded || open ? "" : "bg-slate-100 dark:bg-raised"} ${open ? "bg-slate-200 dark:bg-hover dark:text-white" : ""}`}>
      <span className="grid size-10 shrink-0 place-items-center">{current ? <ProjectIcon project={current} className="size-6" /> : <Icon icon={FunnelSimple} aria-hidden="true" className="size-6" />}</span>
      <span className={`min-w-0 flex-1 truncate pl-1 ${clearable ? "pr-10" : ""}`}>{name}</span>
      {!clearable && <Icon icon={CaretUpDown} aria-hidden="true" className="mx-3 size-4 shrink-0 text-slate-400 dark:text-muted" />}
    </button>
  );

  return (
    <>
      <div className="relative">
        {button}
        {clearable && <button type="button" onClick={() => { setOpen(false); setProject(""); trigger.current?.focus(); }} title="Quitar filtro" aria-label="Quitar filtro de proyecto"
          className="absolute right-2 top-2 grid size-6 place-items-center rounded-md text-slate-500 hover:bg-slate-300/60 hover:text-slate-900 dark:text-muted dark:hover:bg-border-strong dark:hover:text-white">
          <Icon icon={X} className="size-3.5" aria-hidden="true" />
        </button>}
      </div>
      {tip && folded && !open && createPortal(
        <div role="tooltip" style={tip} className="notif-in pointer-events-none fixed z-[100] -translate-y-1/2 whitespace-nowrap rounded-md bg-slate-900 px-2.5 py-1.5 text-xs text-white shadow-lg dark:bg-raised dark:text-text">
          <div className="text-[0.625rem] uppercase tracking-wide opacity-60">Filtro de proyecto</div>
          <div className="font-medium">{name}</div>
        </div>,
        document.body,
      )}
      {open && createPortal(
        // Icons and names line up with those of the field: its border and padding
        // take 3 px, which the icon cell and the gap of each row give back.
        <div ref={panel} className="popup notif-in fixed z-[100] flex max-h-[32.5rem] flex-col overflow-hidden text-sm">
          <div className="shrink-0 border-b border-slate-200 p-0.5 dark:border-border">
            <button type="button" onClick={() => { setOpen(false); setAdding(true); }} className={`${row} ${rowHover} text-slate-500 hover:text-slate-900 dark:text-muted dark:hover:text-text`}>
              <span className={rowIcon}><Icon icon={FolderSimplePlus} aria-hidden="true" className="size-6" /></span>
              <span className="min-w-0 flex-1 truncate">Nuevo proyecto</span>
            </button>
          </div>
          <div role="listbox" className="min-h-0 flex-1 overflow-auto p-0.5">
            {options.map((p, i) => (
              <button key={p.id || "all"} type="button" role="option" aria-selected={p.id === project} data-highlight={i === highlight || undefined} onClick={() => pick(p.id)}
                onContextMenu={!isPhone && p.id ? (e) => openContextMenu(e, p) : undefined}
                className={`${row} ${p.id === project ? optionSelected : i === highlight ? "bg-slate-100 dark:bg-raised" : rowHover}`}>
                <span className={rowIcon}>{p.id ? <ProjectIcon project={p} className="size-6" /> : <Icon icon={FunnelSimple} aria-hidden="true" className="size-6" />}</span>
                <span className="min-w-0 flex-1 truncate">{p.name}</span>
                {p.id === project && <Icon icon={Check} aria-hidden="true" className="size-4 shrink-0" />}
              </button>
            ))}
            {options.length === 0 && <p className="px-3 py-2.5 text-slate-500 dark:text-muted">Ningún proyecto coincide.</p>}
          </div>
          <div className="relative shrink-0 border-t border-slate-200 px-0.5 dark:border-border">
            <span className="pointer-events-none absolute inset-y-0 left-0.5 grid w-[2.125rem] place-items-center text-slate-400 dark:text-muted"><Icon icon={MagnifyingGlass} aria-hidden="true" className="size-5" /></span>
            <Input bare autoFocus value={query} onChange={(e) => { setQuery(e.target.value); setHighlight(0); }} onKeyDown={(e) => { if (e.key === "ArrowDown") { e.preventDefault(); setHighlight((i) => Math.min(i + 1, options.length - 1)); } else if (e.key === "ArrowUp") { e.preventDefault(); setHighlight((i) => Math.max(i - 1, 0)); } else if (e.key === "Enter" && options[highlight]) { e.preventDefault(); pick(options[highlight].id); } }} placeholder="Buscar proyecto…" aria-label="Buscar proyecto" className="h-11 pl-[2.5625rem] pr-3 sm:h-10" />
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
