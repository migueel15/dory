import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowLeft,
  CaretLeft,
  CaretRight,
  Code,
  FloppyDisk,
  FolderOpen,
  GitDiff,
  MagnifyingGlass,
} from "@phosphor-icons/react";
import { FileIcon } from "../../components/file-icon";
import { Icon } from "../../components/icon";
import { askConfirm } from "../../components/confirm";
import { ApiError } from "../../api/http";
import { qk } from "../../api/queries/keys";
import type { FsStatusEntry } from "../../api/types.gen";
import { fileBuffers, useThreadBuffers } from "../../lib/files/buffers";
import { filesApi } from "../../lib/files/client";
import { FileEventsClient } from "../../lib/files/events";
import { statusColorClass } from "../../lib/files/tree";
import { useEditorVim } from "../../lib/files/vim";
import { merge3 } from "../../lib/merge3";
import type { CursorInfo } from "./code-editor";
import { EditorTabs } from "./editor-tabs";
import { FileTree } from "./file-tree";
import { SearchView } from "./search-view";
import { StaleBanner } from "./stale-banner";

const CodeEditor = lazy(() => import("./code-editor"));
const DiffView = lazy(() => import("./diff-view"));

const EMPTY_STATUS: FsStatusEntry[] = [];

type FilesPanelProps = {
  threadId: string;
  active: boolean;
};

export function FilesPanel({ threadId, active }: FilesPanelProps) {
  const qc = useQueryClient();
  const state = useThreadBuffers(threadId);
  const [sidebarMode, setSidebarMode] = useState<"tree" | "search">("tree");
  const [sidebarWidth, setSidebarWidth] = useState(230);
  const [mobileShowEditor, setMobileShowEditor] = useState(false);
  const [vimEnabled, setVimEnabled] = useEditorVim();
  const [vimMode, setVimMode] = useState("");
  const [wordWrap, setWordWrap] = useState(false);
  const [cursorInfo, setCursorInfo] = useState<CursorInfo | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [polling, setPolling] = useState(false);
  const [diskPreviewContent, setDiskPreviewContent] = useState<string | null>(null);

  const activeFile = state.active ? state.files[state.active] : undefined;

  // On phones, a file opened from a reference shows instead of the tree.
  const cursor = activeFile?.cursor;
  useEffect(() => { if (cursor) setMobileShowEditor(true); }, [cursor]);

  const statusQuery = useQuery({
    queryKey: qk.fsStatus(threadId),
    queryFn: ({ signal }) => filesApi.status(threadId, signal),
    enabled: active,
    refetchInterval: polling ? 5000 : false,
  });
  const statusEntries = statusQuery.data?.entries ?? EMPTY_STATUS;

  // Load file content whenever a tab is opened or needs loading.
  const loadFile = useCallback(
    async (path: string, force = false) => {
      try {
        const f = await filesApi.read(threadId, path);
        fileBuffers.loaded(
          threadId,
          path,
          {
            content: f.content,
            version: f.version,
            size: f.size,
            binary: f.binary,
            tooLarge: f.too_large,
            readOnly: f.read_only,
          },
          force,
        );
      } catch (err) {
        fileBuffers.loadError(
          threadId,
          path,
          err instanceof Error ? err.message : "No se pudo leer el archivo",
        );
      }
    },
    [threadId],
  );

  useEffect(() => {
    if (!active || !activeFile?.loading) return;
    void loadFile(activeFile.path);
  }, [active, activeFile?.path, activeFile?.loading, loadFile]);

  // Original content for diff view and editor git gutter.
  const originalQuery = useQuery({
    queryKey: qk.fsOriginal(threadId, activeFile?.path ?? "", "HEAD"),
    queryFn: ({ signal }) => filesApi.original(threadId, activeFile!.path, "HEAD", signal),
    enabled:
      active &&
      !!activeFile &&
      !activeFile.binary &&
      !activeFile.tooLarge &&
      diskPreviewContent === null,
  });

  // Reset disk-conflict diff preview when switching files.
  useEffect(() => {
    setDiskPreviewContent(null);
    setSaveError(null);
  }, [activeFile?.path]);

  // Real-time SSE watcher.
  useEffect(() => {
    const client = new FileEventsClient(threadId, {
      onFallback: (fb) => setPolling(fb),
      onEvent: (ev) => {
        if (ev.type === "status") {
          void qc.invalidateQueries({ queryKey: qk.fsStatus(threadId) });
          return;
        }
        if (ev.type === "created" || ev.type === "removed") {
          void qc.invalidateQueries({ queryKey: qk.fsTree(threadId, ev.dir ?? "") });
          void qc.invalidateQueries({ queryKey: qk.fsStatus(threadId) });
        }
        if (!ev.path) return;
        const cur = fileBuffers.get(threadId).files[ev.path];
        if (!cur) return;

        if (ev.type === "removed") {
          fileBuffers.diskRemoved(threadId, ev.path);
          return;
        }
        if (ev.type === "changed" || ev.type === "created") {
          if (fileBuffers.isOwnSave(threadId, ev.path)) return;
          if (!cur.dirty) {
            void loadFile(ev.path, true);
          } else {
            fileBuffers.diskChanged(threadId, ev.path);
          }
        }
      },
    });
    return () => client.close();
  }, [threadId, qc, loadFile]);

  // Warn on window unload if any file has unsaved changes.
  useEffect(() => {
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (fileBuffers.hasAnyDirty()) {
        e.preventDefault();
        e.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, []);

  const handleSave = useCallback(async () => {
    const f = state.active ? fileBuffers.get(threadId).files[state.active] : undefined;
    if (!f || f.readOnly || f.binary || f.tooLarge) return;
    setSaving(true);
    setSaveError(null);
    try {
      const saved = await filesApi.write(threadId, f.path, f.text, f.version);
      fileBuffers.saved(threadId, f.path, f.text, saved.version);
      void qc.invalidateQueries({ queryKey: qk.fsStatus(threadId) });
    } catch (err) {
      if (err instanceof ApiError && err.code === "revision_conflict") {
        const diskVer = typeof err.params?.version === "string" ? err.params.version : undefined;
        fileBuffers.diskChanged(threadId, f.path, diskVer);
      } else {
        setSaveError(err instanceof Error ? err.message : "No se pudo guardar");
      }
    } finally {
      setSaving(false);
    }
  }, [threadId, state.active, qc]);

  const handleCloseTab = useCallback(
    async (path: string) => {
      const f = fileBuffers.get(threadId).files[path];
      if (f?.dirty && !(await askConfirm(`¿Cerrar "${path}"? Tiene cambios sin guardar.`, "Cerrar sin guardar"))) {
        return;
      }
      fileBuffers.close(threadId, path);
    },
    [threadId],
  );

  const handleCloseOthers = useCallback(
    async (keepPath: string) => {
      const current = fileBuffers.get(threadId);
      const others = current.tabs.filter((p) => p !== keepPath);
      const hasDirty = others.some((p) => current.files[p]?.dirty);
      if (hasDirty && !(await askConfirm("Hay otras pestañas con cambios sin guardar. ¿Cerrarlas igualmente?", "Cerrar sin guardar"))) {
        return;
      }
      for (const p of others) fileBuffers.close(threadId, p);
    },
    [threadId],
  );

  const handleCloseAll = useCallback(async () => {
    const current = fileBuffers.get(threadId);
    const hasDirty = current.tabs.some((p) => current.files[p]?.dirty);
    if (hasDirty && !(await askConfirm("Hay pestañas con cambios sin guardar. ¿Cerrar todas igualmente?", "Cerrar sin guardar"))) {
      return;
    }
    for (const p of [...current.tabs]) fileBuffers.close(threadId, p);
  }, [threadId]);

  const handleTreeOpen = useCallback(
    (path: string, preview: boolean) => {
      fileBuffers.open(threadId, path, { preview });
      setMobileShowEditor(true);
    },
    [threadId],
  );

  const handleTreeRenamed = useCallback(
    (from: string, to: string) => fileBuffers.renamed(threadId, from, to),
    [threadId],
  );

  const handleTreeDeleted = useCallback(
    (path: string) => fileBuffers.diskRemoved(threadId, path),
    [threadId],
  );

  const handleMerge = useCallback(async () => {
    if (!activeFile) return;
    try {
      const disk = await filesApi.read(threadId, activeFile.path);
      const merged = merge3(activeFile.base, activeFile.text, disk.content, "Disco");
      fileBuffers.edit(threadId, activeFile.path, merged.text);
      fileBuffers.keepMine(threadId, activeFile.path, disk.version);
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : "No se pudo combinar");
    }
  }, [threadId, activeFile]);

  const handleViewDiskDiff = useCallback(async () => {
    if (!activeFile) return;
    try {
      const disk = await filesApi.read(threadId, activeFile.path);
      setDiskPreviewContent(disk.content);
      fileBuffers.setView(threadId, activeFile.path, "diff");
    } catch {
      // ignore
    }
  }, [threadId, activeFile]);

  const handleKeepMine = useCallback(async () => {
    if (!activeFile) return;
    try {
      const disk = await filesApi.read(threadId, activeFile.path);
      fileBuffers.keepMine(threadId, activeFile.path, disk.version);
    } catch {
      // ignore
    }
  }, [threadId, activeFile]);

  const toggleVim = () => {
    setVimEnabled(!vimEnabled);
  };

  // Navigate between modified files.
  const modifiedPaths = useMemo(() => statusEntries.map((e) => e.path), [statusEntries]);
  const navigateModified = (delta: number) => {
    if (modifiedPaths.length === 0) return;
    const idx = activeFile ? modifiedPaths.indexOf(activeFile.path) : -1;
    const nextIdx = idx === -1 ? 0 : (idx + delta + modifiedPaths.length) % modifiedPaths.length;
    fileBuffers.open(threadId, modifiedPaths[nextIdx], { preview: false, view: "diff" });
    setMobileShowEditor(true);
  };

  // Sidebar resize drag.
  const startResize = (e: React.MouseEvent) => {
    e.preventDefault();
    const startX = e.clientX;
    const startW = sidebarWidth;
    const onMove = (ev: MouseEvent) => {
      setSidebarWidth(Math.max(160, Math.min(420, startW + (ev.clientX - startX))));
    };
    const onUp = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };

  const canMerge = useMemo(
    () =>
      !!activeFile &&
      activeFile.text.split("\n").length <= 5000 &&
      activeFile.base.split("\n").length <= 5000,
    [activeFile],
  );

  // Avoid flashing the whole file as added while the HEAD baseline loads.
  const diffOriginalPending =
    activeFile?.view === "diff" &&
    diskPreviewContent === null &&
    originalQuery.isPending;

  return (
    <div
      className="flex h-full w-full overflow-hidden bg-white text-slate-800 dark:bg-canvas dark:text-text"
      onKeyDown={(e) => {
        if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === "f") {
          e.preventDefault();
          setSidebarMode("search");
          setMobileShowEditor(false);
        }
      }}
    >
      {/* Left sidebar: Explorer / Search */}
      <div
        data-quote-ui=""
        style={{ width: sidebarWidth }}
        className={`flex h-full shrink-0 select-none flex-col border-r border-slate-200 bg-slate-50/50 dark:border-border dark:bg-surface/40 ${
          mobileShowEditor ? "hidden sm:flex" : "flex w-full sm:w-auto"
        }`}
      >
        <div className="flex items-center border-b border-slate-200 px-1.5 py-1 dark:border-border">
          <button
            type="button"
            onClick={() => setSidebarMode("tree")}
            className={`flex flex-1 items-center justify-center gap-1 rounded py-1 text-xs font-medium transition-colors ${
              sidebarMode === "tree"
                ? "bg-slate-100 text-slate-900 dark:bg-raised dark:text-text"
                : "text-slate-500 hover:text-slate-800 dark:text-muted dark:hover:text-text"
            }`}
          >
            <Icon icon={FolderOpen} className="size-3.5" />
            <span>Explorador</span>
          </button>
          <button
            type="button"
            onClick={() => setSidebarMode("search")}
            className={`flex flex-1 items-center justify-center gap-1 rounded py-1 text-xs font-medium transition-colors ${
              sidebarMode === "search"
                ? "bg-slate-100 text-slate-900 dark:bg-raised dark:text-text"
                : "text-slate-500 hover:text-slate-800 dark:text-muted dark:hover:text-text"
            }`}
          >
            <Icon icon={MagnifyingGlass} className="size-3.5" />
            <span>Buscar</span>
          </button>
        </div>

        <div className="min-h-0 flex-1">
          {sidebarMode === "tree" ? (
            <FileTree
              threadId={threadId}
              activePath={state.active}
              statusEntries={statusEntries}
              onOpen={handleTreeOpen}
              onRenamed={handleTreeRenamed}
              onDeleted={handleTreeDeleted}
            />
          ) : (
            <SearchView
              threadId={threadId}
              onJump={(path, line, col) => {
                fileBuffers.open(threadId, path, { preview: false, view: "editor", line, col });
                setMobileShowEditor(true);
              }}
            />
          )}
        </div>
      </div>

      {/* Resizer */}
      <div
        onMouseDown={startResize}
        className="hidden w-1 shrink-0 cursor-col-resize hover:bg-accent/40 sm:block"
      />

      {/* Right area: Tabs + Header + Editor/Diff */}
      <div
        className={`flex min-w-0 flex-1 flex-col overflow-hidden ${
          mobileShowEditor ? "flex" : "hidden sm:flex"
        }`}
      >
        <EditorTabs
          tabs={state.tabs}
          active={state.active}
          files={state.files}
          onSelect={(path) => fileBuffers.setActive(threadId, path)}
          onPin={(path) => fileBuffers.pin(threadId, path)}
          onClose={handleCloseTab}
          onCloseOthers={handleCloseOthers}
          onCloseAll={handleCloseAll}
          onReorder={(from, to) => fileBuffers.reorder(threadId, from, to)}
        />

        {!activeFile ? (
          <div className="flex flex-1 flex-col items-center justify-center p-6 text-xs text-slate-400 dark:text-muted">
            <div className="w-full max-w-sm text-center">
              <Icon icon={FolderOpen} className="mx-auto mb-2 size-8 opacity-40" />
              <p>Selecciona un archivo del árbol para abrirlo</p>
              {statusEntries.length > 0 && (
                <div className="mt-5 text-left">
                  <div className="mb-1.5 px-1 text-[11px] font-medium text-slate-500 dark:text-muted">
                    Modificados en este hilo ({statusEntries.length})
                  </div>
                  <div className="max-h-56 overflow-y-auto rounded-lg border border-slate-200 bg-slate-50/60 py-1 dark:border-border dark:bg-surface/50">
                    {statusEntries.slice(0, 12).map((entry) => (
                      <button
                        key={entry.path}
                        type="button"
                        onClick={() => {
                          fileBuffers.open(threadId, entry.path, { preview: false, view: "diff" });
                          setMobileShowEditor(true);
                        }}
                        className="flex w-full items-center gap-2 px-2.5 py-1.5 text-left text-slate-700 transition-colors hover:bg-slate-100 dark:text-text-secondary dark:hover:bg-raised"
                      >
                        <FileIcon path={entry.path} className="size-3.5" />
                        <span className="min-w-0 flex-1 truncate font-mono text-[11px]" title={entry.path}>
                          {entry.path}
                        </span>
                        <span className={`shrink-0 font-mono text-[10px] font-semibold ${statusColorClass(entry.code)}`}>
                          {entry.code}
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>
        ) : (
          <>
            {/* File header: breadcrumbs, Editor/Diff toggle, modified nav, Save */}
            <div data-quote-ui="" className="flex select-none items-center justify-between gap-2 border-b border-slate-200 px-2.5 py-1 text-xs dark:border-border">
              <div className="flex min-w-0 items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setMobileShowEditor(false)}
                  className="grid size-6 shrink-0 place-items-center rounded hover:bg-slate-100 sm:hidden dark:hover:bg-raised"
                  aria-label="Volver al árbol"
                >
                  <Icon icon={ArrowLeft} className="size-3.5" />
                </button>
                <FileIcon path={activeFile.path} className="size-3.5" />
                <div className="flex min-w-0 items-center gap-1 truncate font-mono text-[11px]" title={activeFile.path}>
                  {activeFile.path.split("/").map((part, idx, arr) => {
                    const isLast = idx === arr.length - 1;
                    return (
                      <span key={`${idx}-${part}`} className="flex min-w-0 items-center gap-1">
                        {idx > 0 && <span className="text-slate-300 dark:text-border-strong">/</span>}
                        <span
                          className={
                            isLast
                              ? "truncate font-medium text-slate-800 dark:text-text"
                              : "truncate text-slate-400 dark:text-muted"
                          }
                        >
                          {part}
                        </span>
                      </span>
                    );
                  })}
                </div>
                {activeFile.readOnly && (
                  <span className="shrink-0 rounded bg-slate-200 px-1.5 py-0.5 text-[10px] text-slate-600 dark:bg-raised dark:text-muted">
                    Solo lectura
                  </span>
                )}
              </div>

              <div className="flex shrink-0 items-center gap-1">
                {modifiedPaths.length > 0 && (
                  <div className="flex items-center rounded border border-slate-200 dark:border-border">
                    <button
                      type="button"
                      onClick={() => navigateModified(-1)}
                      title="Archivo modificado anterior"
                      className="grid size-6 place-items-center text-slate-500 hover:bg-slate-100 dark:text-muted dark:hover:bg-raised"
                    >
                      <Icon icon={CaretLeft} className="size-3" />
                    </button>
                    <button
                      type="button"
                      onClick={() => navigateModified(1)}
                      title="Siguiente archivo modificado"
                      className="grid size-6 place-items-center text-slate-500 hover:bg-slate-100 dark:text-muted dark:hover:bg-raised"
                    >
                      <Icon icon={CaretRight} className="size-3" />
                    </button>
                  </div>
                )}

                <div className="flex items-center rounded border border-slate-200 p-0.5 dark:border-border">
                  <button
                    type="button"
                    onClick={() => {
                      setDiskPreviewContent(null);
                      fileBuffers.setView(threadId, activeFile.path, "editor");
                    }}
                    className={`flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] ${
                      activeFile.view === "editor"
                        ? "bg-slate-200/80 text-slate-900 dark:bg-raised dark:text-text"
                        : "text-slate-500 dark:text-muted"
                    }`}
                  >
                    <Icon icon={Code} className="size-3" />
                    <span>Editor</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setDiskPreviewContent(null);
                      fileBuffers.setView(threadId, activeFile.path, "diff");
                    }}
                    className={`flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] ${
                      activeFile.view === "diff"
                        ? "bg-slate-200/80 text-slate-900 dark:bg-raised dark:text-text"
                        : "text-slate-500 dark:text-muted"
                    }`}
                  >
                    <Icon icon={GitDiff} className="size-3" />
                    <span>Diff</span>
                  </button>
                </div>

                {activeFile.dirty && !activeFile.readOnly && (
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => void handleSave()}
                    title="Guardar (Ctrl/Cmd+S)"
                    className="flex items-center gap-1 rounded bg-accent px-2 py-0.5 text-[11px] font-medium text-white hover:bg-accent-hover disabled:opacity-50"
                  >
                    <Icon icon={FloppyDisk} className="size-3" />
                    <span>{saving ? "Guardando..." : "Guardar"}</span>
                  </button>
                )}
              </div>
            </div>

            {activeFile.disk && (
              <StaleBanner
                removed={activeFile.disk.removed}
                canMerge={canMerge}
                onReload={() => void loadFile(activeFile.path, true)}
                onViewDiff={() => void handleViewDiskDiff()}
                onMerge={() => void handleMerge()}
                onKeepMine={() => void handleKeepMine()}
              />
            )}

            {saveError && (
              <div className="border-b border-rose-500/30 bg-rose-500/10 px-3 py-1 text-xs text-rose-600 dark:text-rose-400">
                {saveError}
              </div>
            )}

            {/* Main editor / diff area */}
            <div className="min-h-0 flex-1 overflow-hidden">
              {activeFile.loading ? (
                <div className="grid h-full place-items-center text-xs text-slate-400 dark:text-muted">
                  Cargando archivo...
                </div>
              ) : activeFile.error ? (
                <div className="grid h-full place-items-center p-6 text-center text-xs text-rose-500">
                  {activeFile.error}
                </div>
              ) : activeFile.binary ? (
                <div className="grid h-full place-items-center p-6 text-center text-xs text-slate-400 dark:text-muted">
                  Archivo binario ({activeFile.size ?? 0} bytes). No se puede editar como texto.
                </div>
              ) : activeFile.tooLarge ? (
                <div className="grid h-full place-items-center p-6 text-center text-xs text-slate-400 dark:text-muted">
                  Archivo demasiado grande ({Math.round((activeFile.size ?? 0) / 1024)} KiB) para abrirlo en el editor.
                </div>
              ) : (
                <Suspense
                  fallback={
                    <div className="grid h-full place-items-center text-xs text-slate-400 dark:text-muted">
                      Cargando editor...
                    </div>
                  }
                >
                  {activeFile.view === "diff" ? (
                    diffOriginalPending ? (
                      <div className="grid h-full place-items-center text-xs text-slate-400 dark:text-muted">
                        Cargando diferencias...
                      </div>
                    ) : (
                      <DiffView
                        path={activeFile.path}
                        original={
                          diskPreviewContent !== null
                            ? diskPreviewContent
                            : (originalQuery.data?.content ?? "")
                        }
                        value={activeFile.text}
                        readOnly={activeFile.readOnly}
                        vimEnabled={vimEnabled}
                        wordWrap={wordWrap}
                        onChange={(next) => fileBuffers.edit(threadId, activeFile.path, next)}
                        onSave={() => void handleSave()}
                        onVimModeChange={setVimMode}
                      />
                    )
                  ) : (
                    <CodeEditor
                      path={activeFile.path}
                      value={activeFile.text}
                      readOnly={activeFile.readOnly}
                      vimEnabled={vimEnabled}
                      wordWrap={wordWrap}
                      gitOriginal={originalQuery.data?.content}
                      cursor={activeFile.cursor}
                      onCursorReached={(reached) => fileBuffers.reached(threadId, activeFile.path, reached)}
                      onCursorInfoChange={setCursorInfo}
                      onChange={(next) => fileBuffers.edit(threadId, activeFile.path, next)}
                      onSave={() => void handleSave()}
                      onClose={() => handleCloseTab(activeFile.path)}
                      onVimModeChange={setVimMode}
                    />
                  )}
                </Suspense>
              )}
            </div>

            {/* Status bar */}
            <div data-quote-ui="" className="flex select-none items-center justify-between border-t border-slate-200 bg-slate-50/60 px-2.5 py-0.5 text-[11px] text-slate-500 dark:border-border dark:bg-surface/40 dark:text-muted">
              <div className="flex items-center gap-2">
                {vimEnabled && vimMode && (
                  <span className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-semibold ${vimModeBadgeClass(vimMode)}`}>
                    {vimMode}
                  </span>
                )}
                {activeFile.view === "editor" && cursorInfo && (
                  <span className="font-mono text-[10px]">
                    Ln {cursorInfo.line}, Col {cursorInfo.col}
                    {cursorInfo.selected > 0 ? ` (${cursorInfo.selected} sel)` : ""}
                  </span>
                )}
                {polling && (
                  <span className="text-[10px] text-amber-500">Refresco periódico (5s)</span>
                )}
              </div>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => setWordWrap((w) => !w)}
                  aria-pressed={wordWrap}
                  title="Ajuste de línea"
                  className={`rounded px-1.5 py-0.5 font-mono text-[10px] transition-colors ${
                    wordWrap
                      ? "bg-accent/15 text-accent dark:bg-accent-subtle dark:text-accent-text"
                      : "hover:bg-slate-100 dark:hover:bg-raised"
                  }`}
                >
                  WRAP
                </button>
                <button
                  type="button"
                  onClick={toggleVim}
                  aria-pressed={vimEnabled}
                  className={`rounded px-1.5 py-0.5 font-mono text-[10px] transition-colors ${
                    vimEnabled
                      ? "bg-accent/15 text-accent dark:bg-accent-subtle dark:text-accent-text"
                      : "hover:bg-slate-100 dark:hover:bg-raised"
                  }`}
                >
                  VIM {vimEnabled ? "ON" : "OFF"}
                </button>
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

function vimModeBadgeClass(mode: string): string {
  if (mode === "INSERT") {
    return "bg-emerald-500/15 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300";
  }
  if (mode === "VISUAL" || mode === "V-LINE" || mode === "V-BLOCK") {
    return "bg-amber-500/15 text-amber-700 dark:bg-amber-500/20 dark:text-amber-300";
  }
  return "bg-accent/15 text-accent dark:bg-accent-subtle dark:text-accent-text";
}
