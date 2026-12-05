import { AppWindow,ArrowLeft,ArrowsIn,ArrowCounterClockwise,ChatCircle,FileHtml,FileText,LinkSimple,MagnifyingGlass,Plus,Scribble,Trash } from "@phosphor-icons/react";
import { useQueryClient } from "@tanstack/react-query";
import { Link,useNavigate,useParams,useSearch } from "@tanstack/react-router";
import { useEffect,useRef,useState,type ComponentType } from "react";
import { api,type Thread } from "../api/client";
import { useArtifact,useArtifacts,useArtifactThreads } from "../api/queries/artifacts";
import { useCall,useProjects } from "../api/queries/hooks";
import { qk } from "../api/queries/keys";
import { Badge,Button,ErrorText,Input,Modal,Notice,PageHeader,Select,iconButton } from "../components/ui";
import { ArtifactApp } from "../features/artifacts/artifact-app";
import { ArtifactDoc } from "../features/artifacts/artifact-doc";
import { ArtifactPdf } from "../features/artifacts/artifact-pdf";
import { ArtifactWhiteboard } from "../features/artifacts/artifact-whiteboard";
import { FloatingBox,FloatingComposer } from "../features/artifacts/floating-composer";
import { showPanelTab } from "../features/thread/side-panel";
import { autoMessage } from "../lib/auto-message";
import { NewThread } from "./home";

type ArtifactKind = {
  value: string;
  label: string;
  description: string;
  icon: ComponentType<{ className?: string }>;
};

const KINDS: ArtifactKind[] = [
  {
    value: "document",
    label: "Documento",
    description: "Notas, especificaciones o borradores en Markdown editables con tus agentes.",
    icon: FileText,
  },
  {
    value: "whiteboard",
    label: "Pizarra",
    description: "Diagramas y bocetos con Excalidraw que tus agentes pueden leer y dibujar.",
    icon: Scribble,
  },
  {
    value: "app",
    label: "App (React)",
    description: "Aplicación interactiva en React TSX renderizada en el panel lateral con estado persistente.",
    icon: AppWindow,
  },
  {
    value: "html",
    label: "HTML",
    description: "Página HTML persistente y editable renderizada con el tema de Dory.",
    icon: FileHtml,
  },
];

const kindMeta = (kind: string) => KINDS.find((k) => k.value === kind) ?? KINDS[0];

const formatDate = (iso: string) => {
  const d = new Date(iso);
  return d.toLocaleDateString(undefined, { day: "numeric", month: "short", ...(d.getFullYear() !== new Date().getFullYear() ? { year: "numeric" } : {}) });
};

// Artifacts is the global section: every artifact, general or of a project,
// with search, filters and the trash.
export function Artifacts() {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const projects = useProjects();
  const [q, setQ] = useState("");
  const [where, setWhere] = useState("");
  const [kind, setKind] = useState("");
  const [trash, setTrash] = useState(false);
  const [creating, setCreating] = useState(false);
  const list = useArtifacts({ q: q.trim(), kind, archived: trash, ...(where === "general" ? { scope: "general" as const } : { project_id: where }) });
  const restore = useCall(api.artifacts.restore, { onSuccess: () => qc.invalidateQueries({ queryKey: qk.artifacts() }) });
  const projectName = (id: string | null) => (id ? projects.data?.find((p) => p.id === id)?.name ?? "Proyecto" : "General");
  const projectOptions = (projects.data ?? []).map((p) => ({ value: p.id, label: p.name }));
  const activeProjectId = where && where !== "general" ? where : null;

  return (
    <div className="space-y-4">
      <PageHeader title="Artefactos" subtitle="Documentos de Dory, generales o de un proyecto.">
        <Button onClick={() => setCreating(true)}><Plus weight="regular" className="size-4" />Nuevo artefacto</Button>
      </PageHeader>
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative flex-1 sm:max-w-72">
          <MagnifyingGlass aria-hidden="true" className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-slate-400 dark:text-muted" />
          <Input className="pl-8" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Buscar artefactos…" aria-label="Buscar artefactos" />
        </div>
        <Select className="w-48" value={where} onChange={setWhere} options={[{ value: "", label: "Todos los proyectos" }, { value: "general", label: "Generales" }, ...projectOptions]} />
        {KINDS.length > 1 && (
          <div className="flex items-center gap-1" role="group" aria-label="Filtrar por tipo">
            <button type="button" onClick={() => setKind("")} className={`rounded-full px-2.5 py-1 text-xs font-medium transition-colors ${kind === "" ? "bg-slate-900 text-white dark:bg-accent" : "bg-slate-100 text-slate-600 hover:bg-slate-200 dark:bg-raised dark:text-text-secondary dark:hover:text-white"}`}>Todos</button>
            {KINDS.map((k) => (
              <button key={k.value} type="button" onClick={() => setKind(k.value)} className={`rounded-full px-2.5 py-1 text-xs font-medium transition-colors ${kind === k.value ? "bg-slate-900 text-white dark:bg-accent" : "bg-slate-100 text-slate-600 hover:bg-slate-200 dark:bg-raised dark:text-text-secondary dark:hover:text-white"}`}>{k.label}</button>
            ))}
          </div>
        )}
        <Button variant={trash ? "default" : "ghost"} className="sm:ml-auto" aria-pressed={trash} onClick={() => setTrash(!trash)}><Trash className="size-4" />Papelera</Button>
      </div>
      <ErrorText error={list.error ?? restore.error} />
      {!list.data ? <Notice loading={list.isPending} /> : list.data.length === 0 ? <Notice>{trash ? "La papelera está vacía." : "No hay artefactos."}</Notice> : (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {list.data.map((a) => {
            const meta = kindMeta(a.kind);
            const Icon = meta.icon;
            return (
              <div key={a.id} className="group relative flex flex-col rounded-xl border border-slate-200 bg-white transition-all hover:border-slate-300 hover:shadow-sm dark:border-border dark:bg-surface dark:hover:border-border-strong dark:hover:bg-raised/60">
                <Link to="/artifacts/$id" params={{ id: a.id }} className="flex flex-1 flex-col gap-3 p-4">
                  <div className="flex items-start gap-3">
                    <div className="grid size-9 shrink-0 place-items-center rounded-lg bg-slate-100 text-slate-600 transition-colors group-hover:bg-slate-200/80 dark:bg-raised dark:text-text-secondary dark:group-hover:bg-hover dark:group-hover:text-white">
                      <Icon className="size-4.5" />
                    </div>
                    <div className="min-w-0 flex-1">
                      <h3 className="line-clamp-2 text-sm font-semibold leading-snug text-slate-900 dark:text-white">{a.title}</h3>
                      <p className="mt-0.5 text-xs text-slate-500 dark:text-muted">{meta.label}</p>
                    </div>
                  </div>
                  <div className="mt-auto flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-3 text-xs text-slate-500 dark:border-border/60 dark:text-muted">
                    <Badge>{projectName(a.project_id)}</Badge>
                    <div className="flex items-center gap-3">
                      <span className="inline-flex items-center gap-1" title={`${a.threads} ${a.threads === 1 ? "hilo vinculado" : "hilos vinculados"}`}>
                        <ChatCircle className="size-3.5" />
                        {a.threads}
                      </span>
                      <time dateTime={a.updated_at} title={new Date(a.updated_at).toLocaleString()}>{formatDate(a.updated_at)}</time>
                    </div>
                  </div>
                </Link>
                {trash && (
                  <div className="border-t border-slate-100 px-3 py-2 dark:border-border/60">
                    <Button variant="ghost" className="w-full !py-1 text-xs" disabled={restore.isPending} onClick={() => restore.mutate(a.id)}>
                      <ArrowCounterClockwise className="size-3.5" />Restaurar
                    </Button>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
      {creating && (
        <NewArtifactModal
          projectId={activeProjectId}
          projectName={activeProjectId ? projectName(activeProjectId) : undefined}
          onClose={() => setCreating(false)}
          onCreated={(id) => { setCreating(false); void navigate({ to: "/artifacts/$id", params: { id } }); }}
        />
      )}
    </div>
  );
}

function NewArtifactModal({ projectId, projectName, onClose, onCreated }: { projectId: string | null; projectName?: string; onClose: () => void; onCreated: (id: string) => void }) {
  const qc = useQueryClient();
  const create = useCall(
    (kind: string) => {
      const body = kind === "app"
        ? `export default function App() {\n  return (\n    <div style={{ padding: 16 }}>\n      <h2>Nueva app</h2>\n      <p>Pide al agente que construya la aplicación aquí.</p>\n    </div>\n  );\n}\n`
        : kind === "html"
          ? `<div style="padding:16px"><h2>Nueva página HTML</h2></div>`
          : "";
      return api.artifacts.create({ kind, title: "Sin título", body, project_id: projectId });
    },
    { onSuccess: (a) => { void qc.invalidateQueries({ queryKey: qk.artifacts() }); onCreated(a.id); } },
  );
  return (
    <Modal title="Nuevo artefacto" onClose={onClose}>
      <p className="text-sm text-slate-500 dark:text-muted">
        Elige el tipo de artefacto que quieres crear{projectName ? ` en ${projectName}` : ""}.
      </p>
      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
        {KINDS.map((k) => {
          const Icon = k.icon;
          return (
            <button
              key={k.value}
              type="button"
              disabled={create.isPending}
              onClick={() => create.mutate(k.value)}
              className="group flex flex-col items-start gap-2.5 rounded-xl border border-slate-200 bg-white p-4 text-left transition-all hover:border-slate-400 hover:bg-slate-50 disabled:opacity-50 dark:border-border dark:bg-canvas/50 dark:hover:border-border-strong dark:hover:bg-raised"
            >
              <div className="grid size-9 place-items-center rounded-lg bg-slate-100 text-slate-700 transition-colors group-hover:bg-slate-200 dark:bg-raised dark:text-text-secondary dark:group-hover:bg-hover dark:group-hover:text-white">
                <Icon className="size-5" />
              </div>
              <div className="space-y-1">
                <div className="text-sm font-semibold text-slate-900 dark:text-white">{k.label}</div>
                <p className="text-xs leading-relaxed text-slate-500 dark:text-muted">{k.description}</p>
              </div>
            </button>
          );
        })}
      </div>
      <ErrorText error={create.error} />
    </Modal>
  );
}

const NEW = "new";

// ArtifactView is an artifact outside any thread. The box writes by default to
// the linked thread worked on last, or starts a new one, and the view moves
// there with the artifact in full screen.
export function ArtifactView() {
  const { id } = useParams({ strict: false }) as { id: string };
  const fresh = (useSearch({ strict: false }) as { new?: boolean }).new;
  const qc = useQueryClient();
  const navigate = useNavigate();
  const artifact = useArtifact(id);
  const threads = useArtifactThreads(id);
  const [picked, setPicked] = useState<string | undefined>(fresh ? NEW : undefined);
  const target = picked ?? (threads.data ? threads.data[0]?.id ?? NEW : undefined);
  const a = artifact.data;
  const archive = useCall(() => api.artifacts.archive(id), {
    onSuccess: async () => { await qc.invalidateQueries({ queryKey: qk.artifacts() }); await navigate({ to: "/artifacts" }); },
  });
  const goTo = (threadId: string) => {
    showPanelTab(threadId, "artifacts", { artifact: id, full: true });
    void navigate({ to: "/threads/$threadId", params: { threadId } });
  };
  const lead = <Link to="/artifacts" className={iconButton} aria-label="Artefactos" title="Artefactos"><ArrowLeft weight="regular" className="size-4" /></Link>;
  const actions = <>
    {!!threads.data?.length && (
      <LinkedThreadsMenu
        threads={threads.data}
        onSelect={goTo}
        onNew={a && !a.archived_at ? () => setPicked(NEW) : undefined}
      />
    )}
    {target && target !== NEW && (
      <button
        type="button"
        className={iconButton}
        title="Abrir chat con el artefacto en el panel lateral"
        aria-label="Abrir chat con el artefacto en el panel lateral"
        onClick={() => {
          showPanelTab(target, "artifacts", { artifact: id, full: false });
          void navigate({ to: "/threads/$threadId", params: { threadId: target } });
        }}
      >
        <ArrowsIn className="size-4" />
      </button>
    )}
    {a && !a.archived_at && <button type="button" className={iconButton} title="Enviar a la papelera" aria-label="Enviar a la papelera" onClick={() => archive.mutate()} disabled={archive.isPending}><Trash className="size-4" /></button>}
    <ErrorText error={archive.error ?? threads.error} />
  </>;
  return (
    <div className="fixed inset-0 z-[35] flex flex-col bg-slate-50 sm:left-14 dark:bg-canvas">
      {a?.kind === "pdf" ? (
        <ArtifactPdf id={id} threadId={target && target !== NEW ? target : undefined} top bottom="pb-64" lead={lead} actions={actions} />
      ) : a?.kind === "whiteboard" ? (
        <ArtifactWhiteboard id={id} threadId={target && target !== NEW ? target : undefined} top lead={lead} actions={actions} />
      ) : a?.kind === "app" || a?.kind === "html" ? (
        <ArtifactApp id={id} top lead={lead} actions={actions} />
      ) : (
        <ArtifactDoc id={id} top bottom="pb-64" lead={lead} actions={actions} />
      )}
      {a && !a.archived_at && target && (target === NEW ? (
        <FloatingBox>
          <div className="rounded-xl bg-slate-50 px-3 pb-3 dark:bg-canvas">
            <NewThread key={a.id} artifact={{
              project: a.project_id ?? "",
              // The message names the artifact too: the link of a thread of
              // another node may arrive after it.
              message: (text) => {
                const untitled = /^((documento|pizarra) )?sin título$/i.test(a.title.trim());
                const titleHint = untitled ? " Como todavía tiene el título por defecto, ponle un título descriptivo acorde al contenido al empezar a redactarlo o editarlo." : "";
                return autoMessage("artifact", { id: a.id, kind: a.kind, title: a.title }, `Este hilo tiene vinculado el artefacto de Dory ${a.id} (${a.kind}): «${a.title}». ${a.kind === "whiteboard" ? "Es una pizarra: léela con artifact_read (si tiene trazos a mano, abre la imagen que indica o usa artifact_whiteboard_image), dibuja con artifact_whiteboard_apply y señala con artifact_whiteboard_view." : "Léelo con artifact_read y cámbialo con artifact_edit cuando haga falta."}${titleHint}`, text);
              },
              link: (thread) => linkWhenKnown(thread, a.id),
            }} onCreated={goTo} />
          </div>
        </FloatingBox>
      ) : <FloatingComposer key={target} threadId={target} onSent={() => goTo(target)} />)}
    </div>
  );
}

function LinkedThreadsMenu({ threads, onSelect, onNew }: { threads: Thread[]; onSelect: (threadId: string) => void; onNew?: () => void }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        className={iconButton}
        title="Hilos vinculados"
        aria-label="Hilos vinculados"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <LinkSimple className="size-4" />
      </button>
      {open && (
        <div
          role="menu"
          aria-label="Hilos vinculados"
          className="absolute right-0 top-full z-30 mt-1.5 w-64 overflow-hidden rounded-xl border border-slate-200 bg-white py-1 shadow-lg dark:border-border dark:bg-surface"
        >
          <div className="px-3 py-1.5 text-[11px] font-medium text-slate-400 dark:text-muted">Hilos vinculados</div>
          <div className="max-h-60 overflow-y-auto">
            {threads.map((t) => (
              <button
                key={t.id}
                type="button"
                role="menuitem"
                onClick={() => { setOpen(false); onSelect(t.id); }}
                className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-sm text-slate-700 transition-colors hover:bg-slate-100 dark:text-text-secondary dark:hover:bg-hover dark:hover:text-white"
              >
                <ChatCircle className="size-3.5 shrink-0 text-slate-400 dark:text-muted" />
                <span className="min-w-0 flex-1 truncate">{t.title || "Hilo"}</span>
              </button>
            ))}
          </div>
          {onNew && (
            <div className="mt-1 border-t border-slate-100 pt-1 dark:border-border/60">
              <button
                type="button"
                role="menuitem"
                onClick={() => { setOpen(false); onNew(); }}
                className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-sm text-slate-600 transition-colors hover:bg-slate-100 dark:text-muted dark:hover:bg-hover dark:hover:text-white"
              >
                <Plus className="size-3.5 shrink-0" />
                <span>Nuevo hilo</span>
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

// linkWhenKnown links a thread just created, waiting for it when it runs on
// another node and has not reached this one yet.
async function linkWhenKnown(thread: string, artifact: string) {
  for (let attempt = 0; ; attempt++) {
    try {
      await api.artifacts.link(thread, artifact);
      return;
    } catch (e) {
      if (attempt >= 20) throw e;
      await new Promise((done) => setTimeout(done, 500));
    }
  }
}
