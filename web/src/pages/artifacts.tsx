import { ArrowLeft,ArrowCounterClockwise,FileText,Plus,Trash } from "@phosphor-icons/react";
import { useQueryClient } from "@tanstack/react-query";
import { Link,useNavigate,useParams,useSearch } from "@tanstack/react-router";
import { useState } from "react";
import { api,type Thread } from "../api/client";
import { useArtifact,useArtifacts,useArtifactThreads } from "../api/queries/artifacts";
import { useCall,useProjects } from "../api/queries/hooks";
import { qk } from "../api/queries/keys";
import { Button,ErrorText,Input,Notice,PageHeader,Select,iconButton } from "../components/ui";
import { ArtifactDoc } from "../features/artifacts/artifact-doc";
import { FloatingBox,FloatingComposer } from "../features/artifacts/floating-composer";
import { showPanelTab } from "../features/thread/side-panel";
import { autoMessage } from "../lib/auto-message";
import { NewThread } from "./home";

const KINDS = [{ value: "document", label: "Documento" }];
const kindLabel = (kind: string) => KINDS.find((k) => k.value === kind)?.label ?? kind;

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
  return (
    <div className="space-y-4">
      <PageHeader title="Artefactos" subtitle="Documentos de Dory, generales o de un proyecto.">
        <Button onClick={() => setCreating(!creating)}><Plus weight="regular" className="size-4" />Nuevo artefacto</Button>
      </PageHeader>
      {creating && <NewArtifactForm projects={projectOptions} onCreated={(id) => navigate({ to: "/artifacts/$id", params: { id } })} />}
      <div className="flex flex-wrap items-center gap-2">
        <Input className="sm:!w-72" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Buscar en título y contenido…" aria-label="Buscar artefactos" />
        <Select className="w-44" value={where} onChange={setWhere} options={[{ value: "", label: "Todos los proyectos" }, { value: "general", label: "Generales" }, ...projectOptions]} />
        <Select className="w-40" value={kind} onChange={setKind} options={[{ value: "", label: "Todos los tipos" }, ...KINDS]} />
        <Button variant={trash ? "default" : "ghost"} aria-pressed={trash} onClick={() => setTrash(!trash)}><Trash className="size-4" />Papelera</Button>
      </div>
      <ErrorText error={list.error ?? restore.error} />
      {!list.data ? <Notice loading={list.isPending} /> : list.data.length === 0 ? <Notice>{trash ? "La papelera está vacía." : "No hay artefactos."}</Notice> : (
        <ul className="divide-y divide-slate-200 overflow-hidden rounded-lg border border-slate-200 bg-white dark:divide-border dark:border-border dark:bg-surface">
          {list.data.map((a) => (
            <li key={a.id} className="flex items-center gap-2 pr-2 hover:bg-slate-50 dark:hover:bg-raised">
              <Link to="/artifacts/$id" params={{ id: a.id }} className="flex min-w-0 flex-1 flex-wrap items-center gap-x-4 gap-y-1 px-3 py-2.5 text-sm">
                <FileText className="size-4 shrink-0" />
                <span className="min-w-0 flex-1 truncate font-medium">{a.title}</span>
                <span className="text-xs text-slate-500 dark:text-muted">{kindLabel(a.kind)} · {projectName(a.project_id)} · {new Date(a.updated_at).toLocaleString()} · {a.threads} {a.threads === 1 ? "hilo" : "hilos"}</span>
              </Link>
              {trash && <button type="button" className={iconButton} title="Restaurar" aria-label={`Restaurar ${a.title}`} onClick={() => restore.mutate(a.id)}><ArrowCounterClockwise className="size-4" /></button>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function NewArtifactForm({ projects, onCreated }: { projects: { value: string; label: string }[]; onCreated: (id: string) => void }) {
  const [title, setTitle] = useState("");
  const [kind, setKind] = useState("document");
  const [project, setProject] = useState("");
  const create = useCall(() => api.artifacts.create({ kind, title: title.trim(), project_id: project || null }), { onSuccess: (a) => onCreated(a.id) });
  return (
    <form className="flex flex-wrap items-center gap-2" onSubmit={(e) => { e.preventDefault(); if (title.trim() && !create.isPending) create.mutate(); }}>
      <Select className="w-40" value={kind} onChange={setKind} options={KINDS} />
      <Input autoFocus className="sm:!w-72" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Título" aria-label="Título" />
      <Select className="w-44" value={project} onChange={setProject} options={[{ value: "", label: "Sin proyecto" }, ...projects]} />
      <Button type="submit" disabled={!title.trim() || create.isPending}>Crear</Button>
      <ErrorText error={create.error} />
    </form>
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
  const label = (t: Thread) => t.title || "Hilo";
  const selector = !!target && (
    <div className="mx-3 mb-2 flex items-center gap-2 text-xs text-slate-500 sm:mx-6 dark:text-muted">
      <span>Enviar a</span>
      <Select className="max-w-xs" value={target} onChange={setPicked} options={[{ value: NEW, label: "Hilo nuevo" }, ...(threads.data ?? []).map((t) => ({ value: t.id, label: label(t) }))]} />
    </div>
  );
  return (
    <div className="keyboard-follow relative flex h-[calc(100dvh_-_4rem_-_1px_-_var(--tabbar))] min-h-0 flex-col sm:h-[calc(100dvh-3rem-2px)]">
      <ArtifactDoc id={id} top bottom="pb-64"
        lead={<Link to="/artifacts" className={iconButton} aria-label="Artefactos" title="Artefactos"><ArrowLeft weight="regular" className="size-4" /></Link>}
        actions={<>
          {!!threads.data?.length && <Select className="w-44" value="" placeholder="Hilos vinculados" onChange={goTo} options={threads.data.map((t) => ({ value: t.id, label: label(t) }))} />}
          {a && !a.archived_at && <button type="button" className={iconButton} title="Enviar a la papelera" aria-label="Enviar a la papelera" onClick={() => archive.mutate()} disabled={archive.isPending}><Trash className="size-4" /></button>}
          <ErrorText error={archive.error ?? threads.error} />
        </>} />
      {a && !a.archived_at && target && (target === NEW ? (
        <FloatingBox>
          {selector}
          <div className="rounded-xl bg-slate-50 px-3 pb-3 dark:bg-canvas">
            <NewThread key={a.id} artifact={{
              project: a.project_id ?? "",
              // The message names the artifact too: the link of a thread of
              // another node may arrive after it.
              message: (text) => autoMessage("artifact", { title: a.title }, `Este hilo tiene vinculado el artefacto de Dory ${a.id} (${a.kind}): «${a.title}». Léelo con artifact_read y cámbialo con artifact_edit cuando haga falta.`, text),
              link: (thread) => linkWhenKnown(thread, a.id),
            }} onCreated={goTo} />
          </div>
        </FloatingBox>
      ) : <FloatingComposer key={target} threadId={target} above={selector} onSent={() => goTo(target)} />)}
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
