import { memo, useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  CaretDown,
  CaretRight,
  Copy,
  Folder,
  FolderOpen,
  FolderPlus,
  FilePlus,
  GitDiff,
  MagnifyingGlass,
  PencilSimple,
  Trash,
  X,
} from "@phosphor-icons/react";
import { FileIcon } from "../../components/file-icon";
import { Icon } from "../../components/icon";
import { askConfirm } from "../../components/confirm";
import { ContextMenu } from "../../components/context-menu";
import type { FsEntry, FsStatusEntry } from "../../api/types.gen";
import { qk } from "../../api/queries/keys";
import { filesApi } from "../../lib/files/client";
import {
  baseName,
  buildFolderStatusMap,
  buildStatusMap,
  filterEntriesByName,
  filterStatusEntries,
  parentDir,
  statusColorClass,
  strongerStatus,
} from "../../lib/files/tree";
import { storage, storageKeys } from "../../lib/storage";

type FileTreeProps = {
  threadId: string;
  activePath: string | null;
  statusEntries: FsStatusEntry[];
  onOpen: (path: string, preview: boolean) => void;
  onRenamed: (from: string, to: string) => void;
  onDeleted: (path: string) => void;
};

type CreateState = { dir: string; kind: "file" | "dir" };
type ContextState = { x: number; y: number; path: string; kind: "file" | "dir" | "symlink" };

function iconForEntry(path: string, kind: string, open: boolean) {
  if (kind === "dir") {
    return open ? (
      <Icon icon={FolderOpen} className="size-4 shrink-0 text-warning-text" />
    ) : (
      <Icon icon={Folder} className="size-4 shrink-0 text-warning-text" />
    );
  }
  return <FileIcon path={path} className="size-3.5" />;
}

export const FileTree = memo(function FileTree({
  threadId,
  activePath,
  statusEntries,
  onOpen,
  onRenamed,
  onDeleted,
}: FileTreeProps) {
  const qc = useQueryClient();
  const [filter, setFilter] = useState("");
  const [onlyModified, setOnlyModified] = useState(false);
  const [expanded, setExpanded] = useState<string[]>(() =>
    storage.getJSON<string[]>(storageKeys.threadFilesExpanded(threadId), []),
  );
  const [creating, setCreating] = useState<CreateState | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [menu, setMenu] = useState<ContextState | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [dragPath, setDragPath] = useState<string | null>(null);
  const [dropDir, setDropDir] = useState<string | null>(null);
  const expandTimerRef = useRef<number | null>(null);
  const treeScrollRef = useRef<HTMLDivElement>(null);
  const scrollVelocityRef = useRef(0);

  useEffect(() => {
    if (!dragPath) {
      scrollVelocityRef.current = 0;
      return;
    }
    let raf = 0;
    const step = () => {
      const el = treeScrollRef.current;
      if (el && scrollVelocityRef.current !== 0) {
        el.scrollTop += scrollVelocityRef.current;
      }
      raf = window.requestAnimationFrame(step);
    };
    raf = window.requestAnimationFrame(step);
    return () => {
      window.cancelAnimationFrame(raf);
      scrollVelocityRef.current = 0;
    };
  }, [dragPath]);

  const updateDragScroll = (clientY: number) => {
    const el = treeScrollRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const edge = 44;
    const maxSpeed = 12;
    if (clientY < rect.top + edge) {
      const ratio = Math.min(1, Math.max(0, (rect.top + edge - clientY) / edge));
      scrollVelocityRef.current = -Math.max(2, ratio * maxSpeed);
    } else if (clientY > rect.bottom - edge) {
      const ratio = Math.min(1, Math.max(0, (clientY - (rect.bottom - edge)) / edge));
      scrollVelocityRef.current = Math.max(2, ratio * maxSpeed);
    } else {
      scrollVelocityRef.current = 0;
    }
  };

  const clearExpandTimer = () => {
    if (expandTimerRef.current !== null) {
      window.clearTimeout(expandTimerRef.current);
      expandTimerRef.current = null;
    }
  };

  useEffect(() => clearExpandTimer, []);

  const handleDragOverDir = (dir: string | null) => {
    setDropDir(dir);
    clearExpandTimer();
    if (dir && !expanded.includes(dir)) {
      expandTimerRef.current = window.setTimeout(() => {
        ensureExpanded(dir);
        expandTimerRef.current = null;
      }, 500);
    }
  };

  useEffect(() => {
    setExpanded(storage.getJSON<string[]>(storageKeys.threadFilesExpanded(threadId), []));
  }, [threadId]);

  const toggleDir = (dir: string) => {
    setExpanded((prev) => {
      const next = prev.includes(dir) ? prev.filter((d) => d !== dir) : [...prev, dir];
      storage.setJSON(storageKeys.threadFilesExpanded(threadId), next);
      return next;
    });
  };

  const ensureExpanded = (dir: string) => {
    if (!dir) return;
    setExpanded((prev) => {
      if (prev.includes(dir)) return prev;
      const next = [...prev, dir];
      storage.setJSON(storageKeys.threadFilesExpanded(threadId), next);
      return next;
    });
  };

  const statusMap = useMemo(() => buildStatusMap(statusEntries), [statusEntries]);
  const folderStatus = useMemo(() => buildFolderStatusMap(statusEntries), [statusEntries]);

  const invalidateDir = (dir: string) => {
    void qc.invalidateQueries({ queryKey: qk.fsTree(threadId, dir) });
    void qc.invalidateQueries({ queryKey: qk.fsStatus(threadId) });
  };

  const handleCreate = async (dir: string, kind: "file" | "dir", name: string) => {
    const trimmed = name.trim().replace(/^\/+|\/+$/g, "");
    setCreating(null);
    if (!trimmed) return;
    const fullPath = dir ? `${dir}/${trimmed}` : trimmed;
    try {
      setActionError(null);
      await filesApi.create(threadId, fullPath, kind);
      invalidateDir(dir);
      if (kind === "file") onOpen(fullPath, false);
      else ensureExpanded(fullPath);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "No se pudo crear");
    }
  };

  const handleRename = async (from: string, newName: string) => {
    const trimmed = newName.trim();
    setRenaming(null);
    if (!trimmed || trimmed === baseName(from)) return;
    const dir = parentDir(from);
    const to = dir ? `${dir}/${trimmed}` : trimmed;
    try {
      setActionError(null);
      await filesApi.move(threadId, from, to);
      invalidateDir(dir);
      onRenamed(from, to);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "No se pudo renombrar");
    }
  };

  const handleDelete = async (path: string, kind: string) => {
    const label = kind === "dir" ? `la carpeta "${path}" y todo su contenido` : `el archivo "${path}"`;
    if (!(await askConfirm(`¿Borrar ${label}?`, "Borrar"))) return;
    try {
      setActionError(null);
      await filesApi.remove(threadId, path);
      invalidateDir(parentDir(path));
      onDeleted(path);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "No se pudo borrar");
    }
  };

  const canDropInto = (from: string, targetDir: string) => {
    if (!from || from === targetDir) return false;
    if (parentDir(from) === targetDir) return false;
    if (targetDir.startsWith(`${from}/`)) return false;
    return true;
  };

  const handleMove = async (from: string, targetDir: string) => {
    clearExpandTimer();
    setDragPath(null);
    setDropDir(null);
    if (!canDropInto(from, targetDir)) return;
    const to = targetDir ? `${targetDir}/${baseName(from)}` : baseName(from);
    try {
      setActionError(null);
      await filesApi.move(threadId, from, to);
      invalidateDir(parentDir(from));
      invalidateDir(targetDir);
      if (targetDir) ensureExpanded(targetDir);
      onRenamed(from, to);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "No se pudo mover");
    }
  };

  const [collapsedModified, setCollapsedModified] = useState<string[]>([]);

  const toggleModifiedDir = (dir: string) => {
    setCollapsedModified((prev) =>
      prev.includes(dir) ? prev.filter((d) => d !== dir) : [...prev, dir],
    );
  };

  const filteredStatus = useMemo(
    () => filterStatusEntries(statusEntries, filter),
    [statusEntries, filter],
  );
  const modifiedTree = useMemo(() => buildModifiedTree(filteredStatus), [filteredStatus]);

  return (
    <div className="flex h-full select-none flex-col overflow-hidden text-xs">
      {/* Toolbar */}
      <div className="flex items-center gap-1 border-b border-slate-200 px-2 py-1.5 dark:border-border">
        <div className="relative flex-1">
          <Icon icon={MagnifyingGlass} className="pointer-events-none absolute left-2 top-1/2 size-3.5 -translate-y-1/2 text-slate-400 dark:text-muted" />
          <input
            type="text"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder="Filtrar archivos..."
            className="w-full rounded bg-slate-100 py-1 pl-7 pr-6 text-xs text-slate-800 outline-none placeholder:text-slate-400 focus:ring-1 focus:ring-accent-mark dark:bg-raised dark:text-text dark:placeholder:text-muted"
          />
          {filter && (
            <button
              type="button"
              onClick={() => setFilter("")}
              className="absolute right-1.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 dark:text-muted dark:hover:text-text"
            >
              <Icon icon={X} className="size-3" />
            </button>
          )}
        </div>
        <button
          type="button"
          onClick={() => setOnlyModified((v) => !v)}
          title="Solo modificados"
          aria-pressed={onlyModified}
          className={`grid size-6 place-items-center rounded ${
            onlyModified
              ? "bg-warning-subtle text-warning-text"
              : "text-slate-500 hover:bg-slate-100 dark:text-muted dark:hover:bg-raised"
          }`}
        >
          <Icon icon={GitDiff} className="size-3.5" />
        </button>
        <button
          type="button"
          onClick={() => setCreating({ dir: "", kind: "file" })}
          title="Nuevo archivo"
          className="grid size-6 place-items-center rounded text-slate-500 hover:bg-slate-100 dark:text-muted dark:hover:bg-raised"
        >
          <Icon icon={FilePlus} className="size-3.5" />
        </button>
        <button
          type="button"
          onClick={() => setCreating({ dir: "", kind: "dir" })}
          title="Nueva carpeta"
          className="grid size-6 place-items-center rounded text-slate-500 hover:bg-slate-100 dark:text-muted dark:hover:bg-raised"
        >
          <Icon icon={FolderPlus} className="size-3.5" />
        </button>
      </div>

      {actionError && (
        <div className="flex items-center justify-between gap-2 bg-danger-subtle px-2 py-1 text-[11px] text-danger-text">
          <span className="truncate">{actionError}</span>
          <button type="button" onClick={() => setActionError(null)}><Icon icon={X} className="size-3" /></button>
        </div>
      )}

      {/* Body */}
      <div
        ref={treeScrollRef}
        className={`flex-1 overflow-y-auto py-1 ${dropDir === "" ? "bg-accent-mark/5 ring-1 ring-inset ring-accent-mark/40" : ""}`}
        onDragOverCapture={(e) => {
          if (dragPath) updateDragScroll(e.clientY);
        }}
        onDragOver={(e) => {
          if (onlyModified || !dragPath || !canDropInto(dragPath, "")) return;
          e.preventDefault();
          e.dataTransfer.dropEffect = "move";
          if (dropDir !== "") handleDragOverDir("");
        }}
        onDragLeave={(e) => {
          if (e.currentTarget === e.target && dropDir === "") handleDragOverDir(null);
        }}
        onDrop={(e) => {
          if (onlyModified || !dragPath) return;
          e.preventDefault();
          void handleMove(dragPath, "");
        }}
      >
        {onlyModified ? (
          modifiedTree.length === 0 ? (
            <div className="px-3 py-6 text-center text-slate-400 dark:text-muted">
              No hay archivos modificados
            </div>
          ) : (
            <ModifiedTreeBranch
              nodes={modifiedTree}
              depth={0}
              collapsed={collapsedModified}
              activePath={activePath}
              onToggle={toggleModifiedDir}
              onOpen={onOpen}
              onContext={(ctx) => setMenu(ctx)}
            />
          )
        ) : (
          <TreeBranch
            threadId={threadId}
            dir=""
            depth={0}
            filter={filter}
            expanded={expanded}
            activePath={activePath}
            statusMap={statusMap}
            folderStatus={folderStatus}
            creating={creating}
            renaming={renaming}
            dragPath={dragPath}
            dropDir={dropDir}
            canDropInto={canDropInto}
            onDragStartPath={setDragPath}
            onDragOverDir={handleDragOverDir}
            onDropInto={(from, target) => void handleMove(from, target)}
            onDragEnd={() => {
              clearExpandTimer();
              setDragPath(null);
              setDropDir(null);
            }}
            onToggle={toggleDir}
            onOpen={onOpen}
            onContext={(ctx) => setMenu(ctx)}
            onCreateSubmit={handleCreate}
            onCreateCancel={() => setCreating(null)}
            onRenameSubmit={handleRename}
            onRenameCancel={() => setRenaming(null)}
          />
        )}
      </div>

      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          label="Acciones de archivo"
          onClose={() => setMenu(null)}
          actions={[
            ...(menu.kind === "dir"
              ? [
                  {
                    label: "Nuevo archivo",
                    icon: <Icon icon={FilePlus} className="size-4" />,
                    run: () => {
                      ensureExpanded(menu.path);
                      setCreating({ dir: menu.path, kind: "file" });
                    },
                  },
                  {
                    label: "Nueva carpeta",
                    icon: <Icon icon={FolderPlus} className="size-4" />,
                    run: () => {
                      ensureExpanded(menu.path);
                      setCreating({ dir: menu.path, kind: "dir" });
                    },
                  },
                ]
              : []),
            {
              label: "Renombrar",
              icon: <Icon icon={PencilSimple} className="size-4" />,
              separated: menu.kind === "dir",
              run: () => setRenaming(menu.path),
            },
            {
              label: "Copiar ruta",
              icon: <Icon icon={Copy} className="size-4" />,
              run: () => void navigator.clipboard?.writeText(menu.path),
            },
            {
              label: "Borrar",
              icon: <Icon icon={Trash} className="size-4" />,
              danger: true,
              separated: true,
              run: () => void handleDelete(menu.path, menu.kind),
            },
          ]}
        />
      )}
    </div>
  );
});

type ModifiedNode =
  | { kind: "dir"; name: string; path: string; code: string; children: ModifiedNode[] }
  | { kind: "file"; name: string; path: string; code: string };

function buildModifiedTree(entries: FsStatusEntry[]): ModifiedNode[] {
  type DirBuilder = {
    name: string;
    path: string;
    code: string;
    dirs: Map<string, DirBuilder>;
    files: Extract<ModifiedNode, { kind: "file" }>[];
  };
  const root: DirBuilder = { name: "", path: "", code: "", dirs: new Map(), files: [] };

  for (const entry of entries) {
    const parts = entry.path.split("/").filter(Boolean);
    if (parts.length === 0) continue;
    let cur = root;
    for (let i = 0; i < parts.length - 1; i++) {
      const seg = parts[i];
      const dirPath = parts.slice(0, i + 1).join("/");
      let child = cur.dirs.get(seg);
      if (!child) {
        child = { name: seg, path: dirPath, code: entry.code, dirs: new Map(), files: [] };
        cur.dirs.set(seg, child);
      } else {
        child.code = strongerStatus(child.code, entry.code);
      }
      cur = child;
    }
    cur.files.push({
      kind: "file",
      name: parts[parts.length - 1],
      path: entry.path,
      code: entry.code,
    });
  }

  const finalize = (dir: DirBuilder): ModifiedNode[] => {
    const dirs = [...dir.dirs.values()]
      .sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()))
      .map((d): ModifiedNode => ({
        kind: "dir",
        name: d.name,
        path: d.path,
        code: d.code,
        children: finalize(d),
      }));
    const files = [...dir.files].sort((a, b) =>
      a.name.toLowerCase().localeCompare(b.name.toLowerCase()),
    );
    return [...dirs, ...files];
  };

  return finalize(root);
}

function ModifiedTreeBranch({
  nodes,
  depth,
  collapsed,
  activePath,
  onToggle,
  onOpen,
  onContext,
}: {
  nodes: ModifiedNode[];
  depth: number;
  collapsed: string[];
  activePath: string | null;
  onToggle: (dir: string) => void;
  onOpen: (path: string, preview: boolean) => void;
  onContext: (ctx: ContextState) => void;
}) {
  return (
    <>
      {nodes.map((node) => {
        const isDir = node.kind === "dir";
        const isOpen = isDir && !collapsed.includes(node.path);
        const isActive = activePath === node.path;
        return (
          <div key={node.path}>
            <button
              type="button"
              style={{ paddingLeft: depth * 12 + 8 }}
              onClick={() => (isDir ? onToggle(node.path) : onOpen(node.path, true))}
              onDoubleClick={() => {
                if (!isDir) onOpen(node.path, false);
              }}
              onContextMenu={(e) => {
                e.preventDefault();
                onContext({
                  x: e.clientX,
                  y: e.clientY,
                  path: node.path,
                  kind: node.kind,
                });
              }}
              className={`group flex w-full items-center gap-1 pr-2 py-1 text-left ${
                isActive
                  ? "bg-accent-mark/15 text-slate-900 dark:bg-accent-subtle dark:text-text"
                  : "hover:bg-slate-100 dark:hover:bg-raised"
              } text-slate-700 dark:text-text-secondary`}
            >
              <span className="grid size-3.5 shrink-0 place-items-center text-slate-400 dark:text-muted">
                {isDir ? (isOpen ? <Icon icon={CaretDown} className="size-3" /> : <Icon icon={CaretRight} className="size-3" />) : null}
              </span>
              {iconForEntry(node.path, node.kind, isOpen)}
              <span className={`min-w-0 flex-1 truncate ${!isDir && node.code === "D" ? "line-through opacity-70" : ""}`}>
                {node.name}
              </span>
              <span className={`shrink-0 text-[10px] font-semibold ${statusColorClass(node.code)}`}>
                {isDir ? "•" : node.code}
              </span>
            </button>
            {isDir && isOpen && (
              <div className="relative">
                <span
                  aria-hidden="true"
                  style={{ left: depth * 12 + 14 }}
                  className="pointer-events-none absolute inset-y-0 w-px bg-slate-200/80 dark:bg-border/70"
                />
                <ModifiedTreeBranch
                  nodes={node.children}
                  depth={depth + 1}
                  collapsed={collapsed}
                  activePath={activePath}
                  onToggle={onToggle}
                  onOpen={onOpen}
                  onContext={onContext}
                />
              </div>
            )}
          </div>
        );
      })}
    </>
  );
}

type TreeBranchProps = {
  threadId: string;
  dir: string;
  depth: number;
  filter: string;
  expanded: string[];
  activePath: string | null;
  statusMap: Map<string, FsStatusEntry>;
  folderStatus: Map<string, string>;
  creating: CreateState | null;
  renaming: string | null;
  dragPath: string | null;
  dropDir: string | null;
  canDropInto: (from: string, targetDir: string) => boolean;
  onDragStartPath: (path: string) => void;
  onDragOverDir: (dir: string | null) => void;
  onDropInto: (from: string, targetDir: string) => void;
  onDragEnd: () => void;
  onToggle: (dir: string) => void;
  onOpen: (path: string, preview: boolean) => void;
  onContext: (ctx: ContextState) => void;
  onCreateSubmit: (dir: string, kind: "file" | "dir", name: string) => void;
  onCreateCancel: () => void;
  onRenameSubmit: (from: string, newName: string) => void;
  onRenameCancel: () => void;
};

function TreeBranch({
  threadId,
  dir,
  depth,
  filter,
  expanded,
  activePath,
  statusMap,
  folderStatus,
  creating,
  renaming,
  dragPath,
  dropDir,
  canDropInto,
  onDragStartPath,
  onDragOverDir,
  onDropInto,
  onDragEnd,
  onToggle,
  onOpen,
  onContext,
  onCreateSubmit,
  onCreateCancel,
  onRenameSubmit,
  onRenameCancel,
}: TreeBranchProps) {
  const { data, isLoading, error } = useQuery({
    queryKey: qk.fsTree(threadId, dir),
    queryFn: ({ signal }) => filesApi.list(threadId, dir, signal),
    staleTime: 10_000,
  });

  if (isLoading && !data) {
    return (
      <div style={{ paddingLeft: depth * 12 + 16 }} className="py-1 text-slate-400 dark:text-muted">
        Cargando...
      </div>
    );
  }
  if (error) {
    return depth === 0 ? (
      <div className="px-3 py-6 text-center text-slate-400 dark:text-muted">
        {error instanceof Error ? error.message : "No se pudo leer la carpeta"}
      </div>
    ) : null;
  }

  const entries: FsEntry[] = filter ? filterEntriesByName(data ?? [], filter) : (data ?? []);
  const showCreateHere = creating && creating.dir === dir;

  return (
    <>
      {showCreateHere && (
        <InlineNameInput
          depth={depth}
          placeholder={creating.kind === "dir" ? "nombre-carpeta" : "archivo.ts"}
          onSubmit={(name) => onCreateSubmit(dir, creating.kind, name)}
          onCancel={onCreateCancel}
        />
      )}
      {entries.map((entry) => {
        const isDir = entry.kind === "dir";
        const isOpen = isDir && expanded.includes(entry.path);
        const isActive = activePath === entry.path;
        const muted = entry.ignored || entry.hidden;
        const code = isDir ? folderStatus.get(entry.path) : statusMap.get(entry.path)?.code;

        if (renaming === entry.path) {
          return (
            <InlineNameInput
              key={entry.path}
              depth={depth}
              initial={entry.name}
              onSubmit={(name) => onRenameSubmit(entry.path, name)}
              onCancel={onRenameCancel}
            />
          );
        }

        const isDragged = dragPath === entry.path;
        const targetDir = isDir ? entry.path : parentDir(entry.path);
        const isDropFolder = isDir && dropDir === entry.path && dragPath !== null && canDropInto(dragPath, entry.path);

        return (
          <div
            key={entry.path}
            className={isDropFolder ? "rounded-sm bg-accent-mark/10 ring-1 ring-inset ring-accent-mark/40" : undefined}
          >
            <button
              type="button"
              draggable
              style={{ paddingLeft: depth * 12 + 8 }}
              onDragStart={(e) => {
                e.stopPropagation();
                onDragStartPath(entry.path);
                e.dataTransfer.effectAllowed = "move";
                e.dataTransfer.setData("text/plain", entry.path);
              }}
              onDragOver={(e) => {
                if (!dragPath || !canDropInto(dragPath, targetDir)) return;
                e.preventDefault();
                e.stopPropagation();
                e.dataTransfer.dropEffect = "move";
                if (dropDir !== targetDir) onDragOverDir(targetDir);
              }}
              onDragLeave={(e) => {
                e.stopPropagation();
                if (isDir && dropDir === entry.path && !e.currentTarget.parentElement?.contains(e.relatedTarget as Node | null)) {
                  onDragOverDir(null);
                }
              }}
              onDrop={(e) => {
                if (!dragPath) return;
                e.preventDefault();
                e.stopPropagation();
                onDropInto(dragPath, targetDir);
              }}
              onDragEnd={onDragEnd}
              onClick={() => (isDir ? onToggle(entry.path) : onOpen(entry.path, true))}
              onDoubleClick={() => {
                if (!isDir) onOpen(entry.path, false);
              }}
              onContextMenu={(e) => {
                e.preventDefault();
                onContext({
                  x: e.clientX,
                  y: e.clientY,
                  path: entry.path,
                  kind: entry.kind as "file" | "dir" | "symlink",
                });
              }}
              className={`group flex w-full items-center gap-1 pr-2 py-1 text-left ${
                isDropFolder
                  ? "bg-accent-mark/15 text-slate-900 dark:bg-accent-subtle dark:text-text"
                  : isActive
                    ? "bg-accent-mark/15 text-slate-900 dark:bg-accent-subtle dark:text-text"
                    : "hover:bg-slate-100 dark:hover:bg-raised"
              } ${isDragged ? "opacity-40" : ""} ${muted ? "text-slate-400 dark:text-muted" : "text-slate-700 dark:text-text-secondary"}`}
            >
              <span className="grid size-3.5 shrink-0 place-items-center text-slate-400 dark:text-muted">
                {isDir ? (isOpen ? <Icon icon={CaretDown} className="size-3" /> : <Icon icon={CaretRight} className="size-3" />) : null}
              </span>
              {iconForEntry(entry.path, entry.kind, isOpen)}
              <span className="min-w-0 flex-1 truncate">{entry.name}</span>
              {code && (
                <span className={`shrink-0 text-[10px] font-semibold ${statusColorClass(code)}`}>
                  {isDir ? "•" : code}
                </span>
              )}
            </button>
            {isOpen && (
              <div className="relative">
                <span
                  aria-hidden="true"
                  style={{ left: depth * 12 + 14 }}
                  className="pointer-events-none absolute inset-y-0 w-px bg-slate-200/80 dark:bg-border/70"
                />
                <TreeBranch
                  threadId={threadId}
                  dir={entry.path}
                  depth={depth + 1}
                  filter={filter}
                  expanded={expanded}
                  activePath={activePath}
                  statusMap={statusMap}
                  folderStatus={folderStatus}
                  creating={creating}
                  renaming={renaming}
                  dragPath={dragPath}
                  dropDir={dropDir}
                  canDropInto={canDropInto}
                  onDragStartPath={onDragStartPath}
                  onDragOverDir={onDragOverDir}
                  onDropInto={onDropInto}
                  onDragEnd={onDragEnd}
                  onToggle={onToggle}
                  onOpen={onOpen}
                  onContext={onContext}
                  onCreateSubmit={onCreateSubmit}
                  onCreateCancel={onCreateCancel}
                  onRenameSubmit={onRenameSubmit}
                  onRenameCancel={onRenameCancel}
                />
              </div>
            )}
          </div>
        );
      })}
    </>
  );
}

function InlineNameInput({
  depth,
  initial = "",
  placeholder,
  onSubmit,
  onCancel,
}: {
  depth: number;
  initial?: string;
  placeholder?: string;
  onSubmit: (value: string) => void;
  onCancel: () => void;
}) {
  const [val, setVal] = useState(initial);
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    ref.current?.focus();
    ref.current?.select();
  }, []);
  return (
    <div style={{ paddingLeft: depth * 12 + 24 }} className="pr-2 py-0.5">
      <input
        ref={ref}
        type="text"
        value={val}
        placeholder={placeholder}
        onChange={(e) => setVal(e.target.value)}
        onBlur={() => onSubmit(val)}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            onSubmit(val);
          } else if (e.key === "Escape") {
            e.preventDefault();
            onCancel();
          }
        }}
        className="w-full rounded border border-accent-mark bg-white px-1.5 py-0.5 text-xs text-slate-900 outline-none dark:border-accent-border dark:bg-surface dark:text-text"
      />
    </div>
  );
}
