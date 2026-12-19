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
  Lightbulb,
  MagnifyingGlass,
  Warning,
  X,
} from "@phosphor-icons/react";
import { useNavigate } from "@tanstack/react-router";
import { ApiError } from "../../api/http";
import { qk } from "../../api/queries/keys";
import { threadsApi } from "../../api/threads";
import type { FsStatusEntry } from "../../api/types.gen";
import { Label, Select } from "../../components/ui";
import { modelEffort, modelId } from "../../effort";
import { DictationField } from "../composer/dictation-field";
import { ProviderIcon, useLaunchForm } from "../composer/launch-picker";
import { ModelPicker } from "../composer/model-picker";
import { useMobile } from "../../lib/use-mobile";
import { fileBuffers, useThreadBuffers } from "../../lib/files/buffers";
import { makeFilesClient } from "../../lib/files/client";
import { FileEventsClient } from "../../lib/files/events";
import { purgeEditorState } from "../../lib/files/editor-state-cache";
import { scopeKey, threadScope, type FilesScope } from "../../lib/files/scope";
import { showPanelTab } from "../thread/side-panel";
import { baseName } from "../../lib/files/tree";
import { editorExplorerFontSize, useEditorExplorerZoom } from "../../lib/files/editor-settings";
import { useEditorVim } from "../../lib/files/vim";
import { merge3 } from "../../lib/merge3";
import type { FileSelection } from "./code-editor";
import { EditorTabs, FILE_DRAG_TYPE } from "./editor-tabs";
import { FileTree } from "./file-tree";
import { SearchView } from "./search-view";
import { StaleBanner } from "./stale-banner";

const CodeEditor = lazy(() => import("./code-editor"));
const DiffView = lazy(() => import("./diff-view"));

const EMPTY_STATUS: FsStatusEntry[] = [];

// The split-drop hint only offers itself once the drag is well below the
// tabs/header zone; higher up, dragging a tab means reordering it.
const splitDropMinY = (height: number) => Math.max(96, height * 0.25);

type FilesPanelProps = {
  scope: FilesScope;
  active: boolean;
  // Shown at the top of the explorer sidebar (project name with a way back
  // to picking another project); only the project editor passes these.
  title?: string;
  onBack?: () => void;
};

export function FilesPanel({ scope, active, title, onBack }: FilesPanelProps) {
  const key = scopeKey(scope);
  const client = useMemo(() => makeFilesClient(scope), [key]);
  const qc = useQueryClient();
  const navigate = useNavigate();
  // Defaults for a fresh thread when asking about a selection from the
  // project editor; unused for thread scopes (the message goes to that thread).
  // Asking always opens a code thread in the file's project.
  const askLaunch = useLaunchForm({ section: "editor-ask", project: scope.kind === "project" ? scope.id : undefined });
  const askMobile = useMobile();
  // The same model/provider/effort selector as the chats (ModelPicker),
  // wired to the ask launch form exactly like the home composer does.
  const askModels = askLaunch.providers.flatMap((provider) =>
    provider.models.map((model) => ({
      value: JSON.stringify([provider.id, modelId(model)]),
      label: model.name,
      modelId: modelId(model),
      icon: <ProviderIcon driver={provider.id} model={model.slug} />,
      provider: provider.id,
      model,
    })),
  );
  const askEffortsOf = (value: string) => {
    const option = askModels.find((m) => m.value === value);
    const efforts = option?.model.efforts;
    return option && efforts?.length ? { values: efforts, initial: modelEffort(option.provider, option.model) } : undefined;
  };
  const state = useThreadBuffers(key);
  const [sidebarMode, setSidebarMode] = useState<"tree" | "search">("tree");
  const [sidebarWidth, setSidebarWidth] = useState(230);
  const [mobileShowEditor, setMobileShowEditor] = useState(false);
  const [vimEnabled, setVimEnabled] = useEditorVim();
  const [explorerZoom] = useEditorExplorerZoom();
  const [vimMode, setVimMode] = useState("");
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [polling, setPolling] = useState(false);
  const [diskPreviewContent, setDiskPreviewContent] = useState<string | null>(null);
  const [selections, setSelections] = useState<Record<string, FileSelection | null>>({});
  const [askOpen, setAskOpen] = useState(false);
  const [askQuestion, setAskQuestion] = useState("");
  const [askBusy, setAskBusy] = useState(false);
  const [askError, setAskError] = useState<string | null>(null);
  const [askDone, setAskDone] = useState<string | null>(null);
  const [splitSide, setSplitSide] = useState<"left" | "right">("right");
  const [dropSide, setDropSide] = useState<"left" | "right" | null>(null);
  const [saveConflictPath, setSaveConflictPath] = useState<string | null>(null);
  const [dismissedEolPaths, setDismissedEolPaths] = useState<ReadonlySet<string>>(new Set());

  const activeFile = state.active ? state.files[state.active] : undefined;
  const splitFile = state.split && state.split !== state.active ? state.files[state.split] : undefined;
  const activeSelection = activeFile ? (selections[activeFile.path] ?? null) : null;
  const conflictFile = saveConflictPath ? state.files[saveConflictPath] : undefined;

  const statusQuery = useQuery({
    queryKey: qk.fsStatus(key),
    queryFn: ({ signal }) => client.status(signal),
    enabled: active,
    refetchInterval: polling ? 5000 : false,
  });
  const statusEntries = statusQuery.data?.entries ?? EMPTY_STATUS;

  // Load file content whenever a tab is opened or needs loading.
  const loadFile = useCallback(
    async (path: string, force = false) => {
      try {
        const f = await client.read(path);
        fileBuffers.loaded(
          key,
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
          key,
          path,
          err instanceof Error ? err.message : "No se pudo leer el archivo",
        );
      }
    },
    [client, key],
  );

  // Re-reads a file from disk and records it as the known disk content
  // without touching the buffer text (dirty is recomputed against it).
  const probeDisk = useCallback(
    async (path: string) => {
      try {
        const f = await client.read(path);
        fileBuffers.diskProbed(key, path, { content: f.content, version: f.version });
        return fileBuffers.get(key).files[path];
      } catch {
        return undefined;
      }
    },
    [client, key],
  );

  useEffect(() => {
    if (!active || !activeFile?.loading) return;
    void loadFile(activeFile.path);
  }, [active, activeFile?.path, activeFile?.loading, loadFile]);

  // Same for the split pane's file.
  useEffect(() => {
    if (!active || !splitFile?.loading) return;
    void loadFile(splitFile.path);
  }, [active, splitFile?.path, splitFile?.loading, loadFile]);

  // Original content for diff view.
  const originalQuery = useQuery({
    queryKey: qk.fsOriginal(key, activeFile?.path ?? "", "HEAD"),
    queryFn: ({ signal }) => client.original(activeFile!.path, "HEAD", signal),
    enabled: active && !!activeFile && activeFile.view === "diff" && diskPreviewContent === null,
  });

  // Original content for the split pane's diff view.
  const splitOriginalQuery = useQuery({
    queryKey: qk.fsOriginal(key, splitFile?.path ?? "", "HEAD"),
    queryFn: ({ signal }) => client.original(splitFile!.path, "HEAD", signal),
    enabled: active && !!splitFile && splitFile.view === "diff",
  });

  // Reset disk-conflict diff preview when switching files.
  useEffect(() => {
    setDiskPreviewContent(null);
    setSaveError(null);
    setAskOpen(false);
    setAskQuestion("");
    setAskError(null);
    setAskDone(null);
  }, [activeFile?.path]);

  // The ask popover lives off the active file's selection.
  useEffect(() => {
    if (!activeSelection) setAskOpen(false);
  }, [activeSelection]);

  // Real-time SSE watcher.
  useEffect(() => {
    const events = new FileEventsClient(client, {
      onFallback: (fb) => setPolling(fb),
      onEvent: (ev) => {
        if (ev.type === "status") {
          void qc.invalidateQueries({ queryKey: qk.fsStatus(key) });
          return;
        }
        if (ev.type === "created" || ev.type === "removed") {
          void qc.invalidateQueries({ queryKey: qk.fsTree(key, ev.dir ?? "") });
          void qc.invalidateQueries({ queryKey: qk.fsStatus(key) });
        }
        if (!ev.path) return;
        const cur = fileBuffers.get(key).files[ev.path];
        if (!cur) return;

        if (ev.type === "removed") {
          fileBuffers.diskRemoved(key, ev.path);
          return;
        }
        if (ev.type === "changed" || ev.type === "created") {
          if (fileBuffers.isOwnSave(key, ev.path)) return;
          if (!cur.dirty) {
            // Clean buffer: sync to the new disk content.
            void loadFile(ev.path, true);
          } else {
            // Dirty buffer: record what is on disk now (banner + save gate).
            void probeDisk(ev.path);
          }
        }
      },
    });
    return () => events.close();
  }, [client, key, qc, loadFile, probeDisk]);

  // When the SSE watcher overflows into polling mode, keep clean buffers
  // synced by probing the visible files for a newer disk version.
  useEffect(() => {
    if (!polling || !active) return;
    const tick = async () => {
      const s = fileBuffers.get(key);
      for (const p of [s.active, s.split]) {
        if (!p) continue;
        const cur = s.files[p];
        if (!cur || cur.dirty || cur.loading) continue;
        try {
          const f = await client.read(p);
          if (f.version !== cur.version) void loadFile(p, true);
        } catch {
          // Removed or unreadable: the SSE/error states surface it.
        }
      }
    };
    const t = window.setInterval(() => {
      void tick();
    }, 5000);
    return () => window.clearInterval(t);
  }, [polling, active, key, client, loadFile]);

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

  const saveFile = useCallback(
    async (path: string) => {
      const f = fileBuffers.get(key).files[path];
      if (!f || f.readOnly || f.binary || f.tooLarge) return;
      setSaving(true);
      setSaveError(null);
      try {
        const saved = await client.write(f.path, f.text, f.version);
        fileBuffers.saved(key, f.path, f.text, saved.version);
        void qc.invalidateQueries({ queryKey: qk.fsStatus(key) });
      } catch (err) {
        if (err instanceof ApiError && err.code === "revision_conflict") {
          const probed = await probeDisk(f.path);
          if (probed && probed.text !== probed.diskText) setSaveConflictPath(f.path);
        } else {
          setSaveError(err instanceof Error ? err.message : "No se pudo guardar");
        }
      } finally {
        setSaving(false);
      }
    },
    [client, key, qc, probeDisk],
  );

  // Saving while the disk content diverged from what was loaded warns first:
  // the user chooses to overwrite (Guardar igualmente) or cancel the save.
  const requestSave = useCallback(
    (path: string) => {
      const f = fileBuffers.get(key).files[path];
      if (f && f.diskText !== f.base && f.text !== f.diskText) {
        setSaveConflictPath(path);
        return;
      }
      void saveFile(path);
    },
    [key, saveFile],
  );

  // Ask the AI about the current selection. In a thread the question goes to
  // that thread; from the project editor it opens a thread in the project
  // (whose agent can read the rest of the file if it needs context).
  const submitAsk = useCallback(async () => {
    const sel = activeSelection;
    const question = askQuestion.trim();
    if (!sel || !question || askBusy) return;
    const snippet = sel.text.length > 6000 ? `${sel.text.slice(0, 6000)}\n… (recortado)` : sel.text;
    const prompt = [
      "Te pregunto por un fragmento de código de este proyecto.",
      "",
      `Archivo: ${sel.path} (líneas ${sel.startLine}-${sel.endLine})`,
      "```",
      snippet,
      "```",
      "",
      question,
      "",
      "Responde centrándote en el fragmento. Si necesitas más contexto, consulta el resto del archivo" +
        (scope.kind === "project" ? " y archivos relacionados del proyecto" : "") +
        ", pero sin perder el foco en el fragmento.",
    ].join("\n");
    setAskBusy(true);
    setAskError(null);
    setAskDone(null);
    try {
      if (scope.kind === "thread") {
        await threadsApi.send(scope.id, prompt);
        setAskDone("Pregunta enviada al hilo. La respuesta aparecerá en el chat.");
        setAskQuestion("");
      } else {
        if (!askLaunch.ready) {
          setAskError("Sin proveedor de agente disponible en este nodo. Configura uno en Ajustes → Agentes → Proveedores.");
          return;
        }
        const created = await threadsApi.createThread({
          ...askLaunch.value,
          mode: "code",
          project_id: scope.id,
          title: `Pregunta sobre ${baseName(sel.path)}:${sel.startLine}`,
          text: prompt,
        });
        // Open the asked-about file in the new thread's side panel, jumped
        // to the fragment's first line so it is visible in large files too.
        fileBuffers.open(scopeKey(threadScope(created.thread_id)), sel.path, { preview: false, view: "editor", line: sel.startLine });
        showPanelTab(created.thread_id, "files");
        void navigate({ to: "/threads/$threadId", params: { threadId: created.thread_id } });
      }
    } catch (err) {
      setAskError(err instanceof Error ? err.message : "No se pudo enviar la pregunta");
    } finally {
      setAskBusy(false);
    }
  }, [activeSelection, askQuestion, askBusy, scope, askLaunch, navigate]);

  // Dropping a tab onto the editor area opens it split on that side.
  const onEditorDragOver = (e: React.DragEvent) => {
    if (!e.dataTransfer.types.includes(FILE_DRAG_TYPE)) return;
    const r = e.currentTarget.getBoundingClientRect();
    if (e.clientY - r.top < splitDropMinY(r.height)) {
      // Still over the tabs/header zone: that's a tab reorder, not a split.
      setDropSide(null);
      return;
    }
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    setDropSide(e.clientX < r.left + r.width / 3 ? "left" : "right");
  };
  const onEditorDrop = (e: React.DragEvent) => {
    const path = e.dataTransfer.getData(FILE_DRAG_TYPE);
    setDropSide(null);
    if (!path || path === state.active) return;
    const r = e.currentTarget.getBoundingClientRect();
    if (e.clientY - r.top < splitDropMinY(r.height)) return;
    e.preventDefault();
    setSplitSide(e.clientX < r.left + r.width / 3 ? "left" : "right");
    fileBuffers.setSplit(key, path);
  };

  const handleCloseTab = useCallback(
    (path: string) => {
      const f = fileBuffers.get(key).files[path];
      if (f?.dirty && !window.confirm(`"${path}" tiene cambios sin guardar. ¿Cerrar igualmente?`)) {
        return;
      }
      fileBuffers.close(key, path);
      purgeEditorState(`${key}:${path}`);
    },
    [key],
  );

  const handleTreeOpen = useCallback(
    (path: string, preview: boolean) => {
      fileBuffers.open(key, path, { preview });
      setMobileShowEditor(true);
    },
    [key],
  );

  const handleTreeRenamed = useCallback(
    (from: string, to: string) => fileBuffers.renamed(key, from, to),
    [key],
  );

  const handleTreeDeleted = useCallback(
    (path: string) => {
      fileBuffers.diskRemoved(key, path);
      purgeEditorState(`${key}:${path}`);
    },
    [key],
  );

  const handleMerge = useCallback(async () => {
    if (!activeFile) return;
    try {
      const disk = await client.read(activeFile.path);
      const merged = merge3(activeFile.base, activeFile.text, disk.content, "Disco");
      fileBuffers.edit(key, activeFile.path, merged.text);
      fileBuffers.keepMine(key, activeFile.path, disk.version);
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : "No se pudo combinar");
    }
  }, [client, key, activeFile]);

  const handleViewDiskDiff = useCallback(async () => {
    if (!activeFile) return;
    try {
      const disk = await client.read(activeFile.path);
      setDiskPreviewContent(disk.content);
      fileBuffers.setView(key, activeFile.path, "diff");
    } catch {
      // ignore
    }
  }, [client, key, activeFile]);

  const handleKeepMine = useCallback(async () => {
    if (!activeFile) return;
    try {
      const disk = await client.read(activeFile.path);
      fileBuffers.diskProbed(key, activeFile.path, { content: disk.content, version: disk.version });
      fileBuffers.keepMine(key, activeFile.path, disk.version);
    } catch {
      // ignore
    }
  }, [client, key, activeFile]);

  const toggleVim = () => {
    setVimEnabled(!vimEnabled);
  };

  // Navigate between modified files.
  const modifiedPaths = useMemo(() => statusEntries.map((e) => e.path), [statusEntries]);

  // A dismissed LF/CRLF warning stays dismissed for that file until the
  // file is clean again; the next diff cycle shows it once more.
  useEffect(() => {
    if (!statusQuery.data) return;
    setDismissedEolPaths((prev) => {
      if (prev.size === 0) return prev;
      const next = new Set([...prev].filter((p) => modifiedPaths.includes(p)));
      return next.size === prev.size ? prev : next;
    });
  }, [statusQuery.data, modifiedPaths]);
  const navigateModified = (delta: number) => {
    if (modifiedPaths.length === 0) return;
    const idx = activeFile ? modifiedPaths.indexOf(activeFile.path) : -1;
    const nextIdx = idx === -1 ? 0 : (idx + delta + modifiedPaths.length) % modifiedPaths.length;
    fileBuffers.open(key, modifiedPaths[nextIdx], { preview: false, view: "diff" });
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

  const splitDiffPending = splitFile?.view === "diff" && splitOriginalQuery.isPending;

  // In diff mode, surface git's LF→CRLF warning (from the server) or a
  // line-ending mismatch between the buffer and the repo version.
  const diffEolNotice = (() => {
    if (!activeFile || activeFile.view !== "diff") return null;
    if (originalQuery.data?.eol_warning) return originalQuery.data.eol_warning;
    const original = diskPreviewContent ?? originalQuery.data?.content;
    if (original === undefined) return null;
    const bufCRLF = activeFile.text.includes("\r\n");
    const origCRLF = original.includes("\r\n");
    if (bufCRLF && !origCRLF && original.includes("\n")) {
      return "Tu copia usa finales de línea CRLF y la versión del repositorio, LF: git los normalizará al hacer commit y el diff puede mostrar el archivo entero como cambiado.";
    }
    if (!bufCRLF && origCRLF) {
      return "Tu copia usa finales de línea LF y la versión del repositorio, CRLF: git avisará «LF will be replaced by CRLF» al tocar el archivo.";
    }
    return null;
  })();
  const splitDiffNotice = splitFile?.view === "diff" ? (splitOriginalQuery.data?.eol_warning ?? null) : null;

  const visibleDiffEolNotice =
    diffEolNotice && activeFile && !dismissedEolPaths.has(activeFile.path) ? diffEolNotice : null;
  const visibleSplitDiffNotice =
    splitDiffNotice && splitFile && !dismissedEolPaths.has(splitFile.path) ? splitDiffNotice : null;
  const dismissEolNotice = (path: string) => setDismissedEolPaths((prev) => new Set(prev).add(path));

  // The split pane: a second file shown next to the active one.
  const splitPane = splitFile ? (
    <div
      className={`flex min-w-0 flex-1 flex-col overflow-hidden border-slate-200 dark:border-border ${
        splitSide === "left" ? "border-r" : "border-l"
      }`}
    >
      <div className="flex h-8 shrink-0 items-center justify-between gap-2 border-b border-slate-200 px-2.5 text-xs dark:border-border">
        <span className="flex min-w-0 items-center gap-1.5">
          <span className="truncate font-mono text-[11px] text-slate-500 dark:text-muted" title={splitFile.path}>
            {splitFile.path}
          </span>
          {splitFile.dirty && <span aria-label="Cambios sin guardar" className="size-1.5 shrink-0 rounded-full bg-amber-500" />}
        </span>
        <button
          type="button"
          onClick={() => fileBuffers.setSplit(key, null)}
          aria-label="Cerrar la vista dividida"
          title="Cerrar la vista dividida"
          className="grid size-6 shrink-0 place-items-center rounded text-slate-500 hover:bg-slate-100 dark:text-muted dark:hover:bg-raised"
        >
          <X weight="regular" className="size-3.5" />
        </button>
      </div>
      {visibleSplitDiffNotice && (
        <div
          className="flex items-center gap-1.5 border-b border-amber-500/30 bg-amber-500/10 px-2.5 py-1 font-mono text-[11px] text-amber-800 dark:text-amber-300"
          title={visibleSplitDiffNotice}
        >
          <Warning weight="regular" className="size-3.5 shrink-0" />
          <span className="min-w-0 flex-1 truncate">{visibleSplitDiffNotice}</span>
          <button
            type="button"
            onClick={() => dismissEolNotice(splitFile.path)}
            aria-label="Cerrar aviso de finales de línea"
            title="Cerrar aviso"
            className="grid size-5 shrink-0 place-items-center rounded hover:bg-amber-500/20"
          >
            <X weight="regular" className="size-3" />
          </button>
        </div>
      )}
      <div className="min-h-0 flex-1 overflow-hidden">
        {splitFile.loading ? (
          <div className="grid h-full place-items-center text-xs text-slate-400 dark:text-muted">Cargando archivo...</div>
        ) : splitFile.error ? (
          <div className="grid h-full place-items-center p-6 text-center text-xs text-rose-500">{splitFile.error}</div>
        ) : splitFile.binary ? (
          <div className="grid h-full place-items-center p-6 text-center text-xs text-slate-400 dark:text-muted">
            Archivo binario ({splitFile.size ?? 0} bytes). No se puede editar como texto.
          </div>
        ) : splitFile.tooLarge ? (
          <div className="grid h-full place-items-center p-6 text-center text-xs text-slate-400 dark:text-muted">
            Archivo demasiado grande ({Math.round((splitFile.size ?? 0) / 1024)} KiB) para abrirlo en el editor.
          </div>
        ) : (
          <Suspense
            fallback={
              <div className="grid h-full place-items-center text-xs text-slate-400 dark:text-muted">Cargando editor...</div>
            }
          >
            {splitFile.view === "diff" ? (
              splitDiffPending ? (
                <div className="grid h-full place-items-center text-xs text-slate-400 dark:text-muted">Cargando diferencias...</div>
              ) : (
                <DiffView
                  path={splitFile.path}
                  original={splitOriginalQuery.data?.content ?? ""}
                  value={splitFile.text}
                  readOnly={splitFile.readOnly}
                  onChange={(next) => fileBuffers.edit(key, splitFile.path, next)}
                  onSave={() => requestSave(splitFile.path)}
                  onSelectionChange={(sel) => setSelections((m) => ({ ...m, [splitFile.path]: sel }))}
                />
              )
            ) : (
              <CodeEditor
                path={splitFile.path}
                stateId={`${key}:${splitFile.path}`}
                value={splitFile.text}
                readOnly={splitFile.readOnly}
                vimEnabled={vimEnabled}
                cursor={splitFile.cursor}
                onChange={(next) => fileBuffers.edit(key, splitFile.path, next)}
                onSave={() => requestSave(splitFile.path)}
                onClose={() => fileBuffers.setSplit(key, null)}
                onSelectionChange={(sel) => setSelections((m) => ({ ...m, [splitFile.path]: sel }))}
              />
            )}
          </Suspense>
        )}
      </div>
    </div>
  ) : null;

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
        // Explorer zoom (Ajustes → Editor): the sidebar's base font size,
        // scaled here where every descendant inherits it (the old text-xs
        // base, 0.75rem with 1/.75 line height), so it always wins.
        style={{ width: sidebarWidth, fontSize: editorExplorerFontSize(explorerZoom), lineHeight: 1.3333 }}
        className={`flex h-full shrink-0 flex-col border-r border-slate-200 bg-slate-50/50 dark:border-border dark:bg-surface/40 ${
          mobileShowEditor ? "hidden sm:flex" : "flex w-full sm:w-auto"
        }`}
      >
        {(title || onBack) && (
          <div className="flex items-center gap-1.5 border-b border-slate-200 px-2 py-1.5 dark:border-border">
            {onBack && (
              <button
                type="button"
                onClick={() => {
                  setMobileShowEditor(false);
                  onBack();
                }}
                aria-label="Seleccionar otro proyecto"
                title="Seleccionar otro proyecto"
                className="grid size-[2em] shrink-0 place-items-center rounded text-slate-500 hover:bg-slate-100 hover:text-slate-900 dark:text-muted dark:hover:bg-raised dark:hover:text-text"
              >
                <ArrowLeft weight="regular" className="size-[1.1667em]" />
              </button>
            )}
            {title && (
              <span className="min-w-0 flex-1 truncate font-semibold text-slate-800 dark:text-text" title={title}>
                {title}
              </span>
            )}
          </div>
        )}
        <div className="flex items-center border-b border-slate-200 px-1.5 py-1 dark:border-border">
          <button
            type="button"
            onClick={() => setSidebarMode("tree")}
            className={`flex flex-1 items-center justify-center gap-1 rounded py-1 font-medium transition-colors ${
              sidebarMode === "tree"
                ? "bg-slate-100 text-slate-900 dark:bg-raised dark:text-text"
                : "text-slate-500 hover:text-slate-800 dark:text-muted dark:hover:text-text"
            }`}
          >
            <FolderOpen className="size-[1.1667em]" />
            <span>Explorador</span>
          </button>
          <button
            type="button"
            onClick={() => setSidebarMode("search")}
            className={`flex flex-1 items-center justify-center gap-1 rounded py-1 font-medium transition-colors ${
              sidebarMode === "search"
                ? "bg-slate-100 text-slate-900 dark:bg-raised dark:text-text"
                : "text-slate-500 hover:text-slate-800 dark:text-muted dark:hover:text-text"
            }`}
          >
            <MagnifyingGlass className="size-[1.1667em]" />
            <span>Buscar</span>
          </button>
        </div>

        <div className="min-h-0 flex-1">
          {sidebarMode === "tree" ? (
            <FileTree
              scope={scope}
              client={client}
              activePath={state.active}
              statusEntries={statusEntries}
              onOpen={handleTreeOpen}
              onRenamed={handleTreeRenamed}
              onDeleted={handleTreeDeleted}
            />
          ) : (
            <SearchView
              scope={scope}
              client={client}
              onJump={(path, line, col) => {
                fileBuffers.open(key, path, { preview: false, view: "editor", line, col });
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
        className={`relative flex min-w-0 flex-1 flex-col overflow-hidden ${
          mobileShowEditor ? "flex" : "hidden sm:flex"
        }`}
        onDragOver={onEditorDragOver}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node)) setDropSide(null);
        }}
        onDrop={onEditorDrop}
      >
        <EditorTabs
          tabs={state.tabs}
          active={state.active}
          split={state.split}
          files={state.files}
          onSelect={(path) => fileBuffers.setActive(key, path)}
          onPin={(path) => fileBuffers.pin(key, path)}
          onClose={handleCloseTab}
          onReorder={(path, toIndex) => fileBuffers.reorder(key, path, toIndex)}
        />

        {conflictFile && (
          <div role="alertdialog" aria-label="El archivo cambió en disco" className="absolute inset-0 z-40 grid place-items-center bg-black/30 p-4">
            <div className="w-full max-w-sm rounded-xl border border-slate-200 bg-white p-4 shadow-xl dark:border-border dark:bg-surface">
              <div className="flex items-center gap-2">
                <Warning weight="fill" className="size-4 shrink-0 text-amber-500" />
                <h2 className="text-sm font-semibold text-slate-900 dark:text-white">El archivo cambió en disco</h2>
              </div>
              <p className="mt-2 text-xs leading-relaxed text-slate-600 dark:text-muted">
                <span className="font-mono" title={conflictFile.path}>{conflictFile.path}</span> fue modificado por otro
                proceso o agente mientras lo editabas. Si guardas ahora, <strong>sobrescribirás esos cambios</strong> con
                tu versión.
              </p>
              <div className="mt-3 flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setSaveConflictPath(null)}
                  className="rounded px-2.5 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-100 dark:text-muted dark:hover:bg-raised"
                >
                  Cancelar guardado
                </button>
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => {
                    const path = conflictFile.path;
                    setSaveConflictPath(null);
                    void saveFile(path);
                  }}
                  className="rounded bg-accent px-2.5 py-1.5 text-xs font-medium text-white hover:bg-accent-hover disabled:opacity-50"
                >
                  Guardar igualmente
                </button>
              </div>
            </div>
          </div>
        )}

        {!activeFile ? (
          <div className="grid flex-1 place-items-center p-6 text-center text-xs text-slate-400 dark:text-muted">
            <div>
              <FolderOpen className="mx-auto mb-2 size-8 opacity-40" />
              <p>Selecciona un archivo del árbol para abrirlo</p>
            </div>
          </div>
        ) : (
          <>
          <div className="relative flex min-h-0 flex-1 flex-row overflow-hidden">
            {dropSide && (
              <>
                <div
                  aria-hidden="true"
                  className={`pointer-events-none absolute inset-y-0 z-20 bg-accent/10 ring-1 ring-accent ring-inset ${
                    dropSide === "left" ? "left-0 w-1/3" : "right-0 w-1/3"
                  }`}
                />
                <span className={`pointer-events-none absolute top-10 z-20 text-[11px] font-medium text-accent ${dropSide === "left" ? "left-3" : "right-3"}`}>
                  Soltar para abrir al lado
                </span>
              </>
            )}
            {splitSide === "left" && splitPane}
            <div className="relative flex min-w-0 flex-1 flex-col overflow-hidden">
            {/* File header: path, Editor/Diff toggle, modified nav, Save */}
            <div className="flex h-8 shrink-0 items-center justify-between gap-2 border-b border-slate-200 px-2.5 text-xs dark:border-border">
              <div className="flex min-w-0 items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setMobileShowEditor(false)}
                  className="grid size-6 shrink-0 place-items-center rounded hover:bg-slate-100 sm:hidden dark:hover:bg-raised"
                  aria-label="Volver al árbol"
                >
                  <ArrowLeft className="size-3.5" />
                </button>
                <span className="truncate font-mono text-[11px] text-slate-500 dark:text-muted" title={activeFile.path}>
                  {activeFile.path}
                </span>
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
                      <CaretLeft className="size-3" />
                    </button>
                    <button
                      type="button"
                      onClick={() => navigateModified(1)}
                      title="Siguiente archivo modificado"
                      className="grid size-6 place-items-center text-slate-500 hover:bg-slate-100 dark:text-muted dark:hover:bg-raised"
                    >
                      <CaretRight className="size-3" />
                    </button>
                  </div>
                )}

                <button
                  type="button"
                  disabled={!activeSelection}
                  onClick={() => {
                    setAskOpen((o) => !o);
                    setAskError(null);
                    setAskDone(null);
                  }}
                  aria-pressed={askOpen}
                  aria-label="Preguntar a la IA sobre la selección"
                  title={activeSelection ? "Preguntar a la IA sobre la selección" : "Selecciona un fragmento de código para preguntar"}
                  className={`grid size-6 place-items-center rounded transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
                    askOpen
                      ? "bg-accent/20 text-accent dark:bg-accent-subtle dark:text-accent-text"
                      : "text-slate-500 hover:bg-slate-100 hover:text-slate-900 dark:text-muted dark:hover:bg-raised dark:hover:text-text"
                  }`}
                >
                  <Lightbulb weight={activeSelection ? "fill" : "regular"} className="size-3.5" />
                </button>

                <div className="flex items-center rounded border border-slate-200 p-0.5 dark:border-border">
                  <button
                    type="button"
                    onClick={() => {
                      setDiskPreviewContent(null);
                      fileBuffers.setView(key, activeFile.path, "editor");
                    }}
                    className={`flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] ${
                      activeFile.view === "editor"
                        ? "bg-slate-200/80 text-slate-900 dark:bg-raised dark:text-text"
                        : "text-slate-500 dark:text-muted"
                    }`}
                  >
                    <Code className="size-3" />
                    <span>Editor</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setDiskPreviewContent(null);
                      fileBuffers.setView(key, activeFile.path, "diff");
                    }}
                    className={`flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] ${
                      activeFile.view === "diff"
                        ? "bg-slate-200/80 text-slate-900 dark:bg-raised dark:text-text"
                        : "text-slate-500 dark:text-muted"
                    }`}
                  >
                    <GitDiff className="size-3" />
                    <span>Diff</span>
                  </button>
                </div>

                {activeFile.dirty && !activeFile.readOnly && (
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => requestSave(activeFile.path)}
                    title="Guardar (Ctrl/Cmd+S)"
                    className="flex items-center gap-1 rounded bg-accent px-2 py-0.5 text-[11px] font-medium text-white hover:bg-accent-hover disabled:opacity-50"
                  >
                    <FloppyDisk className="size-3" />
                    <span>{saving ? "Guardando..." : "Guardar"}</span>
                  </button>
                )}
              </div>
            </div>

            {askOpen && activeSelection && (
              <div className="absolute right-2 top-10 z-30 w-[min(26rem,calc(100%-1rem))] rounded-lg border border-slate-200 bg-white p-3 shadow-xl dark:border-border dark:bg-surface">
                <div className="mb-2 flex items-center justify-between gap-2">
                  <span className="flex min-w-0 items-center gap-1.5 text-xs font-medium text-slate-800 dark:text-text">
                    <Lightbulb weight="fill" className="size-3.5 shrink-0 text-accent" />
                    <span className="truncate" title={`${activeSelection.path} (líneas ${activeSelection.startLine}-${activeSelection.endLine})`}>
                      Preguntar sobre {baseName(activeSelection.path)}:{activeSelection.startLine}-{activeSelection.endLine}
                    </span>
                  </span>
                  <button
                    type="button"
                    onClick={() => setAskOpen(false)}
                    aria-label="Cerrar"
                    className="grid size-6 shrink-0 place-items-center rounded text-slate-500 hover:bg-slate-100 dark:text-muted dark:hover:bg-raised"
                  >
                    <X weight="regular" className="size-3.5" />
                  </button>
                </div>
                <pre className="mb-2 max-h-28 overflow-auto whitespace-pre-wrap break-words rounded bg-slate-100 p-2 font-mono text-[11px] text-slate-700 dark:bg-raised dark:text-text-secondary">
                  {activeSelection.text.length > 1500 ? `${activeSelection.text.slice(0, 1500)}\n…` : activeSelection.text}
                </pre>
                {scope.kind === "project" && (
                  <div className="mb-2 space-y-2">
                    {askLaunch.nodes.length > 1 && (
                      <Label text="Nodo">
                        <Select value={askLaunch.value.node} onChange={askLaunch.setNode} options={askLaunch.nodes} />
                      </Label>
                    )}
                    <ModelPicker
                      compact={askMobile}
                      align="right"
                      models={askModels}
                      providers={askLaunch.providers}
                      modelId={askLaunch.value.model}
                      selected={askLaunch.value.provider ? JSON.stringify([askLaunch.value.provider, askLaunch.value.model]) : ""}
                      effort={askLaunch.value.effort}
                      effortsOf={askEffortsOf}
                      onSelectClose={() => document.getElementById("editor-ask-question")?.focus()}
                      onChange={(value, effort) => {
                        const picked = askModels.find((m) => m.value === value);
                        if (picked) askLaunch.selectModel(picked.provider, picked.model, effort);
                      }}
                    />
                  </div>
                )}
                <DictationField
                  id="editor-ask-question"
                  autoFocus
                  value={askQuestion}
                  onValue={setAskQuestion}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.shiftKey) {
                      e.preventDefault();
                      void submitAsk();
                    }
                    if (e.key === "Escape") {
                      e.stopPropagation();
                      setAskOpen(false);
                    }
                  }}
                  rows={3}
                  placeholder="¿Qué hace este código? ¿Qué haría si…?"
                  aria-label="Pregunta sobre el fragmento seleccionado"
                />
                {askError && <p role="alert" className="mt-2 text-xs text-rose-600 dark:text-rose-400">{askError}</p>}
                {askDone && <p role="status" className="mt-2 text-xs text-accent dark:text-accent-text">{askDone}</p>}
                <div className="mt-2 flex items-center justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setAskOpen(false)}
                    className="rounded px-2 py-1 text-xs text-slate-500 hover:bg-slate-100 dark:text-muted dark:hover:bg-raised"
                  >
                    {askDone ? "Cerrar" : "Cancelar"}
                  </button>
                  {!askDone && (
                    <button
                      type="button"
                      disabled={askBusy || !askQuestion.trim()}
                      onClick={() => void submitAsk()}
                      className="flex items-center gap-1 rounded bg-accent px-2.5 py-1 text-xs font-medium text-white hover:bg-accent-hover disabled:opacity-50"
                    >
                      <Lightbulb weight="fill" className="size-3.5" />
                      <span>{askBusy ? "Enviando…" : "Preguntar"}</span>
                    </button>
                  )}
                </div>
              </div>
            )}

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

            {visibleDiffEolNotice && (
              <div
                className="flex items-center gap-1.5 border-b border-amber-500/30 bg-amber-500/10 px-3 py-1.5 font-mono text-[11px] text-amber-800 dark:text-amber-300"
                title={visibleDiffEolNotice}
              >
                <Warning weight="regular" className="size-3.5 shrink-0" />
                <span className="min-w-0 flex-1 truncate">{visibleDiffEolNotice}</span>
                <button
                  type="button"
                  onClick={() => dismissEolNotice(activeFile.path)}
                  aria-label="Cerrar aviso de finales de línea"
                  title="Cerrar aviso"
                  className="grid size-5 shrink-0 place-items-center rounded hover:bg-amber-500/20"
                >
                  <X weight="regular" className="size-3" />
                </button>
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
                        onChange={(next) => fileBuffers.edit(key, activeFile.path, next)}
                        onSave={() => requestSave(activeFile.path)}
                        onSelectionChange={(sel) => setSelections((m) => ({ ...m, [activeFile.path]: sel }))}
                      />
                    )
                  ) : (
                    <CodeEditor
                      path={activeFile.path}
                      stateId={`${key}:${activeFile.path}`}
                      value={activeFile.text}
                      readOnly={activeFile.readOnly}
                      vimEnabled={vimEnabled}
                      cursor={activeFile.cursor}
                      onChange={(next) => fileBuffers.edit(key, activeFile.path, next)}
                      onSave={() => requestSave(activeFile.path)}
                      onClose={() => handleCloseTab(activeFile.path)}
                      onVimModeChange={setVimMode}
                      onSelectionChange={(sel) => setSelections((m) => ({ ...m, [activeFile.path]: sel }))}
                    />
                  )}
                </Suspense>
              )}
            </div>

            {/* Status bar */}
            <div className="flex items-center justify-between border-t border-slate-200 px-2.5 py-1 text-[11px] text-slate-500 dark:border-border dark:text-muted">
              <div className="flex items-center gap-2">
                {vimEnabled && vimMode && (
                  <span className="rounded bg-accent/15 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-accent dark:bg-accent-subtle dark:text-accent-text">
                    {vimMode}
                  </span>
                )}
                {polling && (
                  <span className="text-[10px] text-amber-500">Refresco periódico (5s)</span>
                )}
              </div>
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
            {splitSide === "right" && splitPane}
          </div>
          </>
        )}
      </div>
    </div>
  );
}
