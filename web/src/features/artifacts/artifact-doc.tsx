import { askPrompt } from "../../components/confirm";
import { consent, importImage, localImage, readImage, remoteImage } from "../../lib/image-source";
import { DocumentImage } from "./document-image";
import { ClockCounterClockwise,MagnifyingGlass,X } from "@phosphor-icons/react";
import { Icon } from "../../components/icon";
import { useQueryClient } from "@tanstack/react-query";
import { EditorContent } from "@tiptap/react";
import { useEffect,useState,type ReactNode } from "react";
import { api,type Artifact } from "../../api/client";
import type { ArtifactVersionSummary } from "../../api/types.gen";
import { useArtifact,useArtifactDiff,useArtifactVersions } from "../../api/queries/artifacts";
import { useCall,useProjects } from "../../api/queries/hooks";
import { qk } from "../../api/queries/keys";
import { DocSearchBar,FollowButton,syncLabel,useDocEditor,useDocSearch,useFollowing } from "../../components/doc-editor";
import { Button,ErrorText,prose } from "../../components/ui";
import { hasWindowClose } from "../../lib/window-close";

type Props = { threadId?: string; id: string; lead?: ReactNode; actions?: ReactNode; bottom?: string; top?: boolean };

// ArtifactDoc shows one artifact with its title, project and editor. lead and
// actions are what the surrounding view adds to the header; bottom leaves room
// under the text for what floats over it; top says the header sits at the top of
// the window, where its buttons go.
export function ArtifactDoc(props: Props) {
  const artifact = useArtifact(props.id);
  if (artifact.error) return <div className="space-y-2 p-4">{props.lead}<ErrorText error={artifact.error} /></div>;
  return artifact.data ? <Loaded key={props.id} a={artifact.data} {...props} /> : null;
}

function Loaded({ threadId, a, lead, actions, bottom = "", top }: Props & { a: Artifact }) {
  const qc = useQueryClient();
  const projects = useProjects();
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
  const rename = useCall(async (title: string) => keep(await api.artifacts.rename(a.id, title)));
  const restore = useCall(async () => keep(await api.artifacts.restore(a.id)));
  const project = projects.data?.find((p) => p.id === a.project_id);
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className={`flex shrink-0 flex-wrap items-center gap-2 border-b border-slate-200 px-3 py-1.5 text-xs text-slate-500 dark:border-border dark:text-muted ${top && hasWindowClose ? "sm:pr-28" : ""}`}>
        {lead}
        <input key={a.title} defaultValue={a.title} disabled={archived} aria-label="Título del artefacto" placeholder="Sin título"
          onFocus={(e) => { if (e.currentTarget.value === "Sin título") e.currentTarget.select(); }}
          onBlur={(e) => { const title = e.target.value.trim(); if (title && title !== a.title) rename.mutate(title); else e.target.value = a.title; }}
          onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }}
          className="min-w-32 flex-1 truncate rounded bg-transparent px-1.5 py-0.5 text-sm font-semibold text-slate-900 outline-none transition-colors hover:bg-slate-100 focus:bg-slate-100 focus:ring-1 focus:ring-slate-300 dark:text-text dark:hover:bg-raised dark:focus:bg-raised dark:focus:ring-border-strong" />
        <span>{project?.name ?? (a.project_id ? "Proyecto" : "General")}</span>
        <span aria-live="polite">{syncLabel(doc.state)}</span>
        <button type="button" onClick={search.openSearch} title="Buscar en el documento (Ctrl+F)" aria-label="Buscar en el documento"
          className={`flex items-center gap-1 rounded-md px-1.5 py-0.5 ${search.open ? "bg-accent/15 text-accent-text" : "hover:bg-slate-200/70 dark:hover:bg-raised"}`}>
          <Icon icon={MagnifyingGlass} className="size-3.5" />
        </button>
        <button type="button" onClick={() => setHistoryOpen(true)} title="Historial de versiones" aria-label="Historial de versiones"
          className="flex items-center gap-1 rounded-md px-1.5 py-0.5 tabular-nums hover:bg-slate-200/70 dark:hover:bg-raised">
          <Icon icon={ClockCounterClockwise} className="size-3.5" />v{a.revision}
        </button>
        {!archived && <button type="button" className="rounded px-2 py-1 hover:bg-slate-100 dark:hover:bg-raised" onClick={async () => {
          const src = await askPrompt(threadId ? "Ruta de imagen del proyecto o URL HTTPS" : "URL HTTPS de la imagen", "", "Importar");
          if (src) void insertImages([src]);
        }}>Insertar imagen</button>}
        <FollowButton following={following} onChange={setFollow} />
        {actions}
      </div>
      {archived && (
        <p className="m-3 mb-0 flex items-center gap-3 rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:bg-amber-950/40 dark:text-amber-300">
          En la papelera.<Button className="text-xs" onClick={() => restore.mutate()} disabled={restore.isPending}>Restaurar</Button>
        </p>
      )}
      {doc.notice && (
        <p className="m-3 mb-0 flex flex-wrap items-center gap-2 rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:bg-amber-950/40 dark:text-amber-300">
          {doc.notice}<button type="button" className="underline" onClick={doc.dismiss}>Entendido</button>
        </p>
      )}
      <div data-scroller className={`relative min-h-0 flex-1 overflow-y-auto ${bottom}`}>
        <DocSearchBar search={search} />
        <div className="relative mx-auto w-full max-w-[55.2rem]">
          {doc.empty && <p className="pointer-events-none absolute left-5 top-4 text-sm text-slate-400 dark:text-muted">Documento vacío. Escribe o pide al agente que lo escriba.</p>}
          {imageError && <p role="alert" className="px-5 text-sm text-red-600">{imageError}</p>}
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
        </div>
        <div className="px-5 pb-3"><ErrorText error={doc.error ?? rename.error ?? restore.error} /></div>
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
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-[1px]" onClick={onClose}>
      <div role="dialog" aria-modal="true" aria-label="Historial de versiones"
        onClick={(e) => e.stopPropagation()}
        className="flex h-[min(78vh,42rem)] w-full max-w-4xl flex-col overflow-hidden rounded-xl border border-slate-200 bg-white shadow-2xl dark:border-border dark:bg-surface">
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
                  className={`mb-1 flex w-full flex-col gap-1 rounded-lg px-2.5 py-2 text-left text-xs transition-colors ${isSelected ? "bg-accent/15 text-slate-900 dark:text-text" : "text-slate-600 hover:bg-slate-100 dark:text-muted dark:hover:bg-raised"}`}>
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold tabular-nums">v{v.revision}</span>
                    <span className="rounded bg-slate-200/70 px-1.5 py-0.5 text-[10px] font-medium text-slate-700 dark:bg-raised dark:text-muted">
                      {v.author === "agent" ? "Agente" : "Usuario"}
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-2 text-[11px] text-slate-500 dark:text-muted">
                    <span>{formatVersionTime(v.created_at)}</span>
                    <span className="flex items-center gap-1.5 font-mono tabular-nums">
                      {v.added > 0 && <span className="text-emerald-600 dark:text-emerald-400">+{v.added}</span>}
                      {v.removed > 0 && <span className="text-rose-600 dark:text-rose-400">-{v.removed}</span>}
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
                  <span className="flex items-center gap-2 font-mono tabular-nums">
                    <span className="text-emerald-600 dark:text-emerald-400">+{diff.data.added}</span>
                    <span className="text-rose-600 dark:text-rose-400">-{diff.data.removed}</span>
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
                          ? "bg-emerald-500/15 text-emerald-800 dark:text-emerald-300"
                          : line.startsWith("-")
                            ? "bg-rose-500/15 text-rose-800 dark:text-rose-300"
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
