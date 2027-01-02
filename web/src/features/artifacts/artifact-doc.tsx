import { askPrompt } from "../../components/confirm";
import { consent, importImage, localImage, readImage, remoteImage } from "../../lib/image-source";
import { DocumentImage } from "./document-image";
import { ClockCounterClockwise,Crosshair,Image,MagnifyingGlass,X } from "@phosphor-icons/react";
import { Icon } from "../../components/icon";
import { useQueryClient } from "@tanstack/react-query";
import { EditorContent } from "@tiptap/react";
import { useEffect,useState } from "react";
import { api,type Artifact } from "../../api/client";
import type { ArtifactVersionSummary } from "../../api/types.gen";
import { useArtifactDiff,useArtifactVersions } from "../../api/queries/artifacts";
import { qk } from "../../api/queries/keys";
import { DocSearchBar,FollowButton,syncLabel,useDocEditor,useDocSearch,useFollowing } from "../../components/doc-editor";
import { ErrorText,iconButton,prose } from "../../components/ui";
import { useArtifactActions } from "./artifact-actions";
import { ArtifactSidePill } from "./artifact-side-pill";
import { ArtifactDocComments } from "./artifact-doc-comments";
import { DocMarks } from "./artifact-marks";
import { useFoldedTools } from "../thread/panel-bar";
import { ArtifactHeader,floatingRoom,type ArtifactViewProps } from "./artifact-header";

// ArtifactDoc shows a Markdown document: its header and the editor.
export function ArtifactDoc({ threadId, a, lead, actions, titled, more, top, boxed }: ArtifactViewProps & { a: Artifact }) {
  const qc = useQueryClient();
  const folded = useFoldedTools(top);
  const { active: commenting } = useArtifactActions();
  const [following, setFollow] = useFollowing();
  const [historyOpen, setHistoryOpen] = useState(false);
  const archived = !!a.archived_at;
  const keep = (next: Artifact) => {
    qc.setQueryData(qk.artifact(next.id), next);
    void qc.invalidateQueries({ queryKey: qk.artifacts() });
    void qc.invalidateQueries({ queryKey: qk.artifacts("versions", next.id) });
    void qc.invalidateQueries({ queryKey: qk.artifacts("diff", next.id) });
    return next;
  };
  // Saving waits for a longer pause than the plan: each save travels whole to every node.
  const doc = useDocEditor(a, following, {
    extensions: [DocumentImage],
    delay: 1500,
    save: async (body, revision) => keep(await api.artifacts.save(a.id, body, revision)),
    fetch: () => qc.fetchQuery({ queryKey: qk.artifact(a.id), queryFn: () => api.artifacts.get(a.id), staleTime: 0 }),
  });
  const search = useDocSearch(doc.editor);
  const [imageError, setImageError] = useState("");
  const insertImages = async (sources: (File | string)[]) => {
    const editor = doc.editor;
    if (!editor?.isEditable || archived) return;
    setImageError("");
    try {
      for (const source of sources) {
        const remote = typeof source === "string" && remoteImage(source);
        if (remote && !await consent(remote.host)) return;
        if (typeof source === "string" && !remote && (!localImage(source) || !threadId)) throw new Error("Indica una ruta del proyecto o una URL HTTPS.");
        const blob = typeof source === "string" ? await readImage(source, threadId, undefined, !!remote) : source;
        const src = await importImage(blob);
        if (editor.isDestroyed || !editor.isEditable) return;
        const alt = typeof source === "string" ? "Imagen" : source.name;
        editor.chain().focus().insertContent({ type: "image", attrs: { src, alt } }).run();
      }
    } catch (err) {
      setImageError(err instanceof Error ? err.message : "No se pudo importar la imagen.");
    }
  };
  useEffect(() => { doc.editor?.setEditable(!archived, false); }, [doc.editor, archived]);
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === "f") {
        e.preventDefault();
        search.openSearch();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [search]);
  const insertImage = async () => {
    const src = await askPrompt(threadId ? "Ruta de imagen del proyecto o URL HTTPS" : "URL HTTPS de la imagen", "", "Importar");
    if (src) void insertImages([src]);
  };
  const history = () => setHistoryOpen(true);
  const follow = () => setFollow(!following);
  return (
    <div className="flex h-full min-h-0 flex-col">
      <ArtifactHeader a={a} lead={lead} actions={actions} titled={titled} top={top} state={syncLabel(doc.state)}
        more={folded ? [
          { label: "Buscar en el documento", icon: <Icon icon={MagnifyingGlass} className="size-4" />, run: search.openSearch },
          ...(!archived ? [{ label: "Insertar imagen", icon: <Icon icon={Image} className="size-4" />, run: insertImage }] : []),
          { label: following ? "Dejar de seguir al agente" : "Seguir al agente", icon: <Icon icon={Crosshair} className="size-4" />, run: follow },
          { label: `Historial de versiones · v${a.revision}`, icon: <Icon icon={ClockCounterClockwise} className="size-4" />, run: history },
          ...(more ?? []),
        ] : undefined}
        tools={!folded && <>
          <button type="button" onClick={search.openSearch} title="Buscar en el documento (Ctrl+F)" aria-label="Buscar en el documento" aria-pressed={search.open}
            className={`${iconButton} ${search.open ? "!bg-accent-subtle !text-accent-text" : ""}`}>
            <Icon icon={MagnifyingGlass} className="size-4" />
          </button>
          {!archived && <button type="button" title="Insertar imagen" aria-label="Insertar imagen" className={iconButton} onClick={insertImage}><Icon icon={Image} className="size-4" /></button>}
          <FollowButton following={following} onChange={setFollow} icon />
          <button type="button" onClick={history} title="Historial de versiones" aria-label={`Historial de versiones, v${a.revision}`}
            className={`${iconButton} gap-1 px-1.5 text-xs tabular-nums`}>
            <Icon icon={ClockCounterClockwise} className="size-4" />v{a.revision}
          </button>
        </>} />
      {doc.notice && (
        <p className="m-3 mb-0 flex flex-wrap items-center gap-2 rounded-md bg-warning-subtle px-3 py-2 text-xs text-warning-text">
          {doc.notice}<button type="button" className="underline" onClick={doc.dismiss}>Entendido</button>
        </p>
      )}
      <div data-keyboard={boxed ? "dock" : undefined} className="relative min-h-0 flex-1">
        <div data-scroller className={`relative h-full overflow-y-auto ${boxed ? floatingRoom : "pb-16"}`}>
          <DocSearchBar search={search} />
          <div className="relative mx-auto w-full max-w-[55.2rem]">
            {doc.empty && <p className="pointer-events-none absolute left-5 top-4 text-sm text-slate-400 dark:text-muted">Documento vacío. Escribe o pide al agente que lo escriba.</p>}
            {imageError && <p role="alert" className="px-5 text-sm text-danger-text">{imageError}</p>}
            <EditorContent onPasteCapture={e => {
              const files = Array.from(e.clipboardData.files).filter(f => f.type.startsWith("image/"));
              if (archived || !files.length) return;
              e.preventDefault(); e.stopPropagation();
              void insertImages(files);
            }} onDragOverCapture={e => { if (e.dataTransfer.types.includes("Files")) e.preventDefault(); }}
            onDropCapture={e => {
              const files = Array.from(e.dataTransfer.files).filter(f => f.type.startsWith("image/"));
              if (!files.length) return;
              e.preventDefault(); e.stopPropagation();
              const pos = doc.editor?.view.posAtCoords({ left: e.clientX, top: e.clientY });
              if (pos && !archived) doc.editor?.commands.setTextSelection(pos.pos);
              void insertImages(files);
            }} editor={doc.editor} data-doc-editor data-artifact-id={a.id} data-artifact-title={a.title} data-panel-focus className={`${prose} plan-editor px-5 py-4`} />
            {commenting && !archived && doc.editor && <ArtifactDocComments artifact={a} editor={doc.editor} />}
            {!archived && doc.editor && <DocMarks artifact={a.id} editor={doc.editor} />}
          </div>
          <div className="px-5 pb-3"><ErrorText error={doc.error} /></div>
        </div>
        {!boxed && threadId && !a.archived_at && <ArtifactSidePill />}
      </div>
      {historyOpen && <ArtifactHistoryModal id={a.id} title={a.title} onClose={() => setHistoryOpen(false)} />}
    </div>
  );
}

function formatVersionTime(iso: string) {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(undefined, { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
}

function ArtifactHistoryModal({ id, title, onClose }: { id: string; title: string; onClose: () => void }) {
  const versions = useArtifactVersions(id, true);
  const [selected, setSelected] = useState<number | undefined>(undefined);
  const activeRev = selected ?? versions.data?.[0]?.revision;
  const diff = useArtifactDiff(id, activeRev ? { to: activeRev } : undefined, activeRev !== undefined);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  return (
    <div className="safe-area fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-[1px]" onClick={onClose}>
      <div role="dialog" aria-modal="true" aria-label="Historial de versiones"
        onClick={(e) => e.stopPropagation()}
        className="flex h-[min(78vh,42rem)] w-full max-w-4xl flex-col overflow-hidden rounded-xl border border-slate-200 bg-white shadow-2xl dark:border-border-strong dark:bg-surface">
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-slate-200 px-4 py-3 dark:border-border">
          <div className="flex min-w-0 items-center gap-2">
            <Icon icon={ClockCounterClockwise} className="size-4 shrink-0 text-slate-500 dark:text-muted" />
            <h2 className="truncate text-sm font-semibold text-slate-900 dark:text-text">Historial · {title}</h2>
            {versions.data && (
              <span className="shrink-0 rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-600 dark:bg-raised dark:text-muted">
                {versions.data.length} {versions.data.length === 1 ? "versión" : "versiones"}
              </span>
            )}
          </div>
          <button type="button" onClick={onClose} aria-label="Cerrar historial"
            className="rounded-md p-1 text-slate-500 hover:bg-slate-100 dark:text-muted dark:hover:bg-raised">
            <Icon icon={X} className="size-4" />
          </button>
        </div>
        <div className="grid min-h-0 flex-1 grid-cols-1 divide-y divide-slate-200 dark:divide-border sm:grid-cols-[16rem_1fr] sm:divide-x sm:divide-y-0">
          <div className="min-h-0 overflow-y-auto p-2">
            {versions.error && <ErrorText error={versions.error} />}
            {versions.isLoading && <p className="p-2 text-xs text-slate-400 dark:text-muted">Cargando versiones…</p>}
            {versions.data?.map((v: ArtifactVersionSummary) => {
              const isSelected = v.revision === activeRev;
              return (
                <button key={v.revision} type="button" onClick={() => setSelected(v.revision)}
                  className={`mb-1 flex w-full flex-col gap-1 rounded-lg px-2.5 py-2 text-left text-xs transition-colors ${isSelected ? "bg-accent-mark/15 text-slate-900 dark:text-text" : "text-slate-600 hover:bg-slate-100 dark:text-muted dark:hover:bg-raised"}`}>
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold tabular-nums">v{v.revision}</span>
                    <span className="rounded bg-slate-200/70 px-1.5 py-0.5 text-[10px] font-medium text-slate-700 dark:bg-raised dark:text-muted">
                      {v.author === "agent" ? "Agente" : "Usuario"}
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-2 text-[11px] text-slate-500 dark:text-muted">
                    <span>{formatVersionTime(v.created_at)}</span>
                    <span className="flex items-center gap-1.5 tabular-nums">
                      {v.added > 0 && <span className="text-success-text">+{v.added}</span>}
                      {v.removed > 0 && <span className="text-danger-text">-{v.removed}</span>}
                      {v.added === 0 && v.removed === 0 && <span>0</span>}
                    </span>
                  </div>
                </button>
              );
            })}
          </div>
          <div className="flex min-h-0 flex-col overflow-hidden">
            {diff.error && <div className="p-4"><ErrorText error={diff.error} /></div>}
            {diff.isLoading && <p className="p-4 text-xs text-slate-400 dark:text-muted">Calculando diff…</p>}
            {diff.data && (
              <>
                <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-4 py-2 text-xs text-slate-500 dark:border-border dark:text-muted">
                  <span className="font-medium text-slate-700 dark:text-text">
                    {diff.data.from > 0 ? `v${diff.data.from} → v${diff.data.to}` : `v${diff.data.to} (versión inicial)`}
                  </span>
                  <span className="flex items-center gap-2 tabular-nums">
                    <span className="text-success-text">+{diff.data.added}</span>
                    <span className="text-danger-text">-{diff.data.removed}</span>
                  </span>
                </div>
                {diff.data.title_from && diff.data.title_from !== diff.data.title_to && (
                  <div className="border-b border-slate-200 bg-slate-50 px-4 py-1.5 text-xs text-slate-600 dark:border-border dark:bg-raised/40 dark:text-muted">
                    Título: <span className="line-through opacity-75">{diff.data.title_from}</span> → <span className="font-medium text-slate-900 dark:text-text">{diff.data.title_to}</span>
                  </div>
                )}
                <div className="min-h-0 flex-1 overflow-auto p-3 font-mono text-xs leading-relaxed">
                  {!diff.data.diff ? (
                    <p className="text-slate-400 dark:text-muted">Sin cambios en el contenido.</p>
                  ) : (
                    diff.data.diff.split("\n").map((line, i) => {
                      const cls = line.startsWith("@@")
                        ? "bg-slate-100 text-slate-500 dark:bg-raised dark:text-muted"
                        : line.startsWith("+")
                          ? "bg-success-subtle text-success-text"
                          : line.startsWith("-")
                            ? "bg-danger-subtle text-danger-text"
                            : "text-slate-600 dark:text-muted";
                      return (
                        <div key={i} className={`whitespace-pre-wrap break-words px-2 py-0.5 ${cls}`}>
                          {line || " "}
                        </div>
                      );
                    })
                  )}
                </div>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
