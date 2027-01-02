import { ArrowLeft,ArrowsIn,ArrowCounterClockwise,ChatCircle,CaretDown,Plus,Trash } from "@phosphor-icons/react";
import { useAnchor } from "../lib/anchor";
import { ARTIFACT_KINDS, ArtifactIcon, artifactKind, ArtifactTile } from "../components/artifact-kind";
import type { ContextAction } from "../components/context-menu";
import { Icon } from "../components/icon";
import { useQueryClient } from "@tanstack/react-query";
import { Link,useNavigate,useParams,useSearch } from "@tanstack/react-router";
import { useEffect,useRef,useState,type ReactNode } from "react";
import { api,type Thread } from "../api/client";
import { useArtifact,useArtifacts,useArtifactThreads } from "../api/queries/artifacts";
import { useCall,useProjects } from "../api/queries/hooks";
import { qk } from "../api/queries/keys";
import { Badge, Button, ErrorText, Modal, Notice, PageHeader, popupRow, Select, iconButton, FilterBar, SearchInput, Segmented } from "../components/ui";
import { ArtifactActionScope,useArtifactActions } from "../features/artifacts/artifact-actions";
import { ArtifactBody } from "../features/artifacts/artifact-body";
import { FloatingBox,FloatingComposer } from "../features/artifacts/floating-composer";
import { showArtifactTab,SidePanelToggle,type SidePanelState } from "../features/thread/side-panel";
import { autoMessage } from "../lib/auto-message";
import { NewThread } from "./home";

// What can be created here; a PDF is uploaded instead.
const CREATABLE = [
  { kind: "document", description: "Notas, especificaciones o borradores en Markdown editables con tus agentes." },
  { kind: "whiteboard", description: "Diagramas y bocetos con Excalidraw que tus agentes pueden leer y dibujar." },
  { kind: "app", description: "Aplicación interactiva en React TSX renderizada en el panel lateral con estado persistente." },
];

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
        <Button onClick={() => setCreating(true)}><Icon icon={Plus} className="size-4" />Nuevo artefacto</Button>
      </PageHeader>
      <FilterBar>
        <Segmented label="Estado" value={trash ? "trash" : "active"} onChange={(v) => setTrash(v === "trash")} options={[["active", "Activos"], ["trash", "Papelera"]]} />
        <SearchInput className="min-w-48 flex-1" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Buscar artefactos…" aria-label="Buscar artefactos" />
        <Select ariaLabel="Proyecto" className="w-48" value={where} onChange={setWhere} options={[{ value: "", label: "Todos los proyectos" }, { value: "general", label: "Generales" }, ...projectOptions]} />
        <Select ariaLabel="Tipo" className="w-44" value={kind} onChange={setKind} options={[{ value: "", label: "Todos los tipos" }, ...Object.entries(ARTIFACT_KINDS).map(([value, k]) => ({ value, label: k.label, icon: <ArtifactIcon kind={value} /> }))]} />
      </FilterBar>
      <ErrorText error={list.error ?? restore.error} />
      {!list.data ? <Notice loading={list.isPending} /> : list.data.length === 0 ? <Notice>{trash ? "La papelera está vacía." : "No hay artefactos."}</Notice> : (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {list.data.map((a) => {
            return (
              <div key={a.id} className="group relative flex flex-col rounded-xl border border-slate-200 bg-white transition-all hover:border-slate-300 hover:shadow-sm dark:border-border dark:bg-surface dark:hover:border-border-strong dark:hover:bg-raised/60">
                <Link to="/artifacts/$id" params={{ id: a.id }} className="flex flex-1 flex-col gap-3 p-4">
                  <div className="flex items-start gap-3">
                    <ArtifactTile kind={a.kind} />
                    <div className="min-w-0 flex-1">
                      <h3 className="line-clamp-2 text-sm font-semibold leading-snug text-slate-900 dark:text-white">{a.title}</h3>
                      <p className="mt-0.5 text-xs text-slate-500 dark:text-muted">{artifactKind(a.kind).label}</p>
                    </div>
                  </div>
                  <div className="mt-auto flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-3 text-xs text-slate-500 dark:border-border/60 dark:text-muted">
                    <Badge>{projectName(a.project_id)}</Badge>
                    <div className="flex items-center gap-3">
                      <span className="inline-flex items-center gap-1" title={`${a.threads} ${a.threads === 1 ? "hilo vinculado" : "hilos vinculados"}`}>
                        <Icon icon={ChatCircle} className="size-3.5" />
                        {a.threads}
                      </span>
                      <time dateTime={a.updated_at} title={new Date(a.updated_at).toLocaleString()}>{formatDate(a.updated_at)}</time>
                    </div>
                  </div>
                </Link>
                {trash && (
                  <div className="border-t border-slate-100 px-3 py-2 dark:border-border/60">
                    <Button variant="ghost" className="w-full !py-1 text-xs" disabled={restore.isPending} onClick={() => restore.mutate(a.id)}>
                      <Icon icon={ArrowCounterClockwise} className="size-3.5" />Restaurar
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

export function NewArtifactModal({ projectId, projectName, onClose, onCreated }: { projectId: string | null; projectName?: string; onClose: () => void; onCreated: (id: string) => void }) {
  const qc = useQueryClient();
  const create = useCall(
    (kind: string) => {
      const body = kind === "app"
        ? `export default function App() {\n  return (\n    <div style={{ padding: 16 }}>\n      <h2>Nueva app</h2>\n      <p>Pide al agente que construya la aplicación aquí.</p>\n    </div>\n  );\n}\n`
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
        {CREATABLE.map((k) => {
          return (
            <button
              key={k.kind}
              type="button"
              disabled={create.isPending}
              onClick={() => create.mutate(k.kind)}
              className="group flex flex-col items-start gap-2.5 rounded-xl border border-slate-200 bg-white p-4 text-left transition-all hover:border-slate-400 hover:bg-slate-50 disabled:opacity-50 dark:border-border dark:bg-canvas/50 dark:hover:border-border-strong dark:hover:bg-raised"
            >
              <ArtifactTile kind={k.kind} />
              <div className="space-y-1">
                <div className="text-sm font-semibold text-slate-900 dark:text-white">{artifactKind(k.kind).label}</div>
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
  return <ArtifactScreen key={id} id={id} fresh={fresh} />;
}

// LeaveOnEscape goes back to the panel with Esc, unless the key is for something
// open over the artifact, a comment under way or a field being written in.
function LeaveOnEscape({ onLeave }: { onLeave: () => void }) {
  const { active } = useArtifactActions();
  const leave = useRef(onLeave);
  useEffect(() => { leave.current = onLeave; });
  useEffect(() => {
    if (active) return;
    // It looks before anything else handles the key, while what it closes is still there.
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.isComposing || !(e.target instanceof Element)) return;
      if (e.target !== document.body && !e.target.closest("[data-artifact-screen]")) return;
      if (e.target.closest('input, textarea, select, [contenteditable="true"], .excalidraw')) return;
      const over = document.querySelectorAll('.popup, dialog[open], [aria-modal="true"]');
      if (![...over].some((el) => el.getClientRects().length)) leave.current();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [active]);
  return null;
}

// The same screen before and after sending a message. Inside a thread the
// destination is fixed, and the full screen of its panel (panel, with switcher to
// change tab). In Artefactos it defaults to the last linked thread.
export function ArtifactScreen({ id, threadId, fresh, panel, switcher }: { id: string; threadId?: string; fresh?: boolean; panel?: SidePanelState; switcher?: ReactNode }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const a = useArtifact(id).data;
  const threads = useArtifactThreads(id);
  const [newThread, setNewThread] = useState(false);
  const target = threadId ?? (fresh || newThread ? NEW : threads.data ? threads.data[0]?.id ?? NEW : undefined);
  const linked = target === NEW ? undefined : target;
  const live = !!a && !a.archived_at;
  const toPanel = (thread: string) => showArtifactTab(thread, id, undefined, false);
  const archive = useCall(() => api.artifacts.archive(id), {
    onSuccess: async () => {
      if (threadId) toPanel(threadId);
      await qc.invalidateQueries({ queryKey: qk.artifacts() });
      await navigate({ to: "/artifacts" });
    },
  });
  const onNew = () => {
    if (threadId) void navigate({ to: "/artifacts/$id", params: { id }, search: { new: true } });
    else setNewThread(true);
  };
  const goTo = (threadId: string) => {
    showArtifactTab(threadId, id, { back: true }, true);
    void navigate({ to: "/threads/$threadId", params: { threadId } });
  };
  const tab = panel?.full;
  const place = tab ? panel.meta[tab] : undefined;
  // From the panel the way back is the button that expanded it.
  const lead = <>{(!panel || place?.back) && <Link to="/artifacts" className={`${iconButton} max-sm:size-11`} aria-label="Artefactos" title="Artefactos"><Icon icon={ArrowLeft} className="size-4" /></Link>}{switcher}</>;
  const actions = !!threads.data?.length && <LinkedThreadsMenu threads={threads.data} onSelect={goTo} onNew={live ? onNew : undefined} />;
  const more: ContextAction[] = [];
  if (linked && !threadId) more.push({
    label: "Abrir en el panel del hilo", icon: <Icon icon={ArrowsIn} className="size-4" />,
    run: () => {
      toPanel(linked);
      void navigate({ to: "/threads/$threadId", params: { threadId: linked } });
    },
  });
  if (live) more.push({
    label: "Enviar a la papelera", icon: <Icon icon={Trash} className="size-4" />, danger: true, separated: more.length > 0,
    disabled: archive.isPending, run: () => archive.mutate(),
  });
  return (
    <div data-artifact-screen className={`flex min-w-0 flex-col bg-slate-50 dark:bg-canvas max-sm:safe-area max-sm:fixed max-sm:inset-x-0 max-sm:top-0 max-sm:bottom-[calc(0px_-_var(--keyboard-resize,0px))] max-sm:z-[35] ${threadId ? "sm:relative sm:flex-1" : "sm:full-section"}`}>
      <ErrorText error={archive.error ?? threads.error} />
      <ArtifactActionScope threadId={linked}>
        {panel && <LeaveOnEscape onLeave={panel.toggleExpanded} />}
        <ArtifactBody id={id} threadId={linked} top titled={!!switcher} lead={lead} actions={actions} more={more} end={panel && <SidePanelToggle panel={panel} inline />}
          initialPage={place?.page} onPageChange={tab ? (page, visiblePages) => panel.setMeta(tab, { page, visiblePages }) : undefined} />
        {live && target && (
          <FloatingBox>
            {linked ? (
              <FloatingComposer key={linked} threadId={linked} artifact={a} onSent={threadId ? undefined : () => goTo(linked)} />
            ) : (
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
            )}
          </FloatingBox>
        )}
      </ArtifactActionScope>
    </div>
  );
}

function LinkedThreadsMenu({ threads, onSelect, onNew }: { threads: Thread[]; onSelect: (threadId: string) => void; onNew?: () => void }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  useAnchor({ open, trigger: ref, panel, at: "bottom-left" });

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
        className={`${iconButton} gap-1 px-2 text-sm font-medium max-sm:h-11`}
        title="Hilos vinculados"
        aria-label="Hilos vinculados"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        Hilos<Icon icon={CaretDown} className="size-3.5" />
      </button>
      {open && (
        <div
          ref={panel}
          role="menu"
          aria-label="Hilos vinculados"
          className="popup fixed z-30 w-64 overflow-hidden p-1"
        >
          <div className="px-2 py-1.5 text-[0.6875rem] font-medium text-slate-500 dark:text-muted">Hilos vinculados</div>
          <div className="max-h-60 overflow-y-auto">
            {threads.map((t) => (
              <button
                key={t.id}
                type="button"
                role="menuitem"
                onClick={() => { setOpen(false); onSelect(t.id); }}
                className={popupRow}
              >
                <Icon icon={ChatCircle} className="size-3.5 shrink-0 text-slate-500 dark:text-muted" />
                <span className="min-w-0 flex-1 truncate">{t.title || "Hilo"}</span>
              </button>
            ))}
          </div>
          {onNew && (
            <div className="mt-1 border-t border-slate-200 pt-1 dark:border-border">
              <button
                type="button"
                role="menuitem"
                onClick={() => { setOpen(false); onNew(); }}
                className={`${popupRow} text-slate-500 dark:text-muted`}
              >
                <Icon icon={Plus} className="size-3.5 shrink-0" />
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
