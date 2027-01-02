import { ArrowLeft,ChatCircle,ChatCircleDots,LinkBreak,Plus,Trash,UploadSimple } from "@phosphor-icons/react";
import { ArtifactIcon } from "../../components/artifact-kind";
import type { ContextAction } from "../../components/context-menu";
import { Icon } from "../../components/icon";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useEffect,useRef,useState } from "react";
import { api,type ArtifactSummary } from "../../api/client";
import { useArtifact,useArtifacts,useArtifactThreads,useThreadArtifacts } from "../../api/queries/artifacts";
import { useCall } from "../../api/queries/hooks";
import { qk } from "../../api/queries/keys";
import { Button,ErrorText,Input,iconButton } from "../../components/ui";
import { artifactOf,artifactTab } from "../thread/panel-state";
import { useFoldedTools } from "../thread/panel-bar";
import { showArtifactTab,type SidePanelState } from "../thread/side-panel";
import { useMobile } from "../../lib/use-mobile";
import { ArtifactActionScope,useArtifactActions } from "./artifact-actions";
import { ArtifactBody } from "./artifact-body";
import { FloatingBox,FloatingComposer } from "./floating-composer";
import { LinkedThreadsMenu } from "./linked-threads-menu";
import { uploadPdfArtifact } from "./pdf-utils";

// ArtifactsPanel is a tab with an artifact or, without one, the list of those
// linked to the thread, which turns into the one chosen.
export function ArtifactsPanel({ tab, threadId, projectId, panel }: { tab: string; threadId: string; projectId: string | null; panel: SidePanelState }) {
  const qc = useQueryClient();
  const linked = useThreadArtifacts(threadId);
  const [adding, setAdding] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [uploadErr, setUploadErr] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const selected = artifactOf(tab);
  const open = (artifact?: string) => panel.swap(tab, artifact ? artifactTab(artifact) : "artifacts");
  const refresh = () => qc.invalidateQueries({ queryKey: qk.artifacts() });

  const onPdfPick = async (file: File | undefined) => {
    if (!file) return;
    setUploading(true);
    setUploadErr(null);
    try {
      await uploadPdfArtifact({ file, threadId, projectId });
      void refresh();
    } catch (err) {
      setUploadErr(err instanceof Error ? err.message : String(err));
    } finally {
      setUploading(false);
      if (fileInput.current) fileInput.current.value = "";
    }
  };

  if (selected) return <OpenArtifact key={selected} id={selected} tab={tab} threadId={threadId} panel={panel} onList={() => open()} />;
  return (
    <div className="space-y-3 p-3">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-sm font-semibold">{adding ? "Añadir un artefacto" : "Artefactos del hilo"}</h2>
        <div className="flex items-center gap-1">
          {!adding && (
            <>
              <input
                ref={fileInput}
                type="file"
                accept="application/pdf,.pdf"
                className="hidden"
                onChange={(e) => void onPdfPick(e.target.files?.[0])}
              />
              <Button variant="ghost" className="text-xs" disabled={uploading} onClick={() => fileInput.current?.click()}>
                <Icon icon={UploadSimple} className="size-3.5" />
                {uploading ? "Subiendo…" : "Subir PDF"}
              </Button>
            </>
          )}
          <Button variant="ghost" className="text-xs" onClick={() => setAdding(!adding)}>{adding ? "Cancelar" : <><Icon icon={Plus} className="size-3.5" />Añadir</>}</Button>
        </div>
      </div>
      {adding ? <AddArtifact threadId={threadId} projectId={projectId} linked={linked.data ?? []} onAdded={(id) => { setAdding(false); open(id); void refresh(); }} />
        : <>
          <ErrorText error={uploadErr ?? linked.error} />
          {linked.data?.length === 0 && <p className="text-sm text-slate-500 dark:text-muted">Ningún artefacto vinculado. Añade uno, sube un PDF o pide al agente que lo cree.</p>}
          <ul className="space-y-1">{linked.data?.map((a) => <li key={a.id}><Row a={a} onClick={() => open(a.id)} /></li>)}</ul>
        </>}
    </div>
  );
}

// OpenArtifact is an artifact in its tab, in the panel or in full screen. It is
// the same view in both, so what it has loaded, its page and its changes stay:
// in full screen the pill turns into the box of the thread.
function OpenArtifact({ id, tab, threadId, panel, onList }: { id: string; tab: string; threadId: string; panel: SidePanelState; onList: () => void }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const mobile = useMobile();
  const full = panel.full === tab;
  const folded = useFoldedTools(full);
  const a = useArtifact(id).data;
  const known = useThreadArtifacts(threadId).data?.find((l) => l.id === id);
  const threads = useArtifactThreads(id).data;
  const [startedFull] = useState(full);
  const [moved, setMoved] = useState(false);
  if (!moved && full !== startedFull) setMoved(true);
  const refresh = () => qc.invalidateQueries({ queryKey: qk.artifacts() });
  const unlink = useCall(() => api.artifacts.unlink(threadId, id), { onSuccess: () => { onList(); return refresh(); } });
  const archive = useCall(() => api.artifacts.archive(id), {
    onSuccess: async () => {
      showArtifactTab(threadId, id, undefined, false);
      await refresh();
      await navigate({ to: "/artifacts" });
    },
  });
  const live = !!a && !a.archived_at;
  const place = panel.meta[tab];
  const toNew = () => void navigate({ to: "/artifacts/$id", params: { id }, search: { new: true } });
  const goTo = (thread: string) => {
    showArtifactTab(thread, id, { back: true }, true);
    void navigate({ to: "/threads/$threadId", params: { threadId: thread } });
  };
  const fromArtifacts = full && !!place?.back;
  const leadName = fromArtifacts ? "Artefactos" : "Artefactos del hilo";
  const lead = <button type="button" className={`${iconButton} max-sm:size-11`} title={leadName} aria-label={leadName}
    onClick={() => (fromArtifacts ? void navigate({ to: "/artifacts" }) : onList())}><Icon icon={ArrowLeft} className="size-4" /></button>;
  const inPanel: ContextAction[] = [
    { label: "Nuevo hilo con este artefacto", icon: <Icon icon={ChatCircleDots} className="size-4" />, run: toNew },
    ...(known ? [{ label: "Desvincular del hilo", icon: <Icon icon={LinkBreak} className="size-4" />, run: () => unlink.mutate(undefined) }] : []),
  ];
  const inFull: ContextAction[] = [
    ...(mobile && threads?.length ? [{
      label: "Hilos vinculados", icon: <Icon icon={ChatCircle} className="size-4" />,
      children: [
        ...threads.map((t) => ({ label: t.title || "Hilo", icon: <Icon icon={ChatCircle} className="size-4" />, run: () => goTo(t.id) })),
        ...(live ? [{ label: "Nuevo hilo", icon: <Icon icon={Plus} className="size-4" />, separated: true, run: toNew }] : []),
      ],
    }] : []),
    ...(live ? [{ label: "Enviar a la papelera", icon: <Icon icon={Trash} className="size-4" />, danger: true, separated: true, disabled: archive.isPending, run: () => archive.mutate(undefined) }] : []),
  ];
  const actions = full
    ? !mobile && !!threads?.length && <LinkedThreadsMenu threads={threads} onSelect={goTo} onNew={live ? toNew : undefined} />
    : !folded && inPanel.map(({ label, icon, run }) => <button key={label} type="button" className={iconButton} title={label} aria-label={label} onClick={run}>{icon}</button>);
  return (
    <ArtifactActionScope threadId={threadId}>
      <div data-artifact-screen={full || undefined} className="relative flex h-full min-h-0 flex-col">
        {full && <LeaveOnEscape onLeave={panel.toggleExpanded} />}
        <ErrorText error={unlink.error ?? archive.error} />
        <div className="min-h-0 flex-1">
          <ArtifactBody id={id} kind={known?.kind} threadId={threadId} top={full} titled lead={lead} actions={actions} more={full ? inFull : folded ? inPanel : undefined}
            initialPage={place?.page ?? 1} onPageChange={(page, visiblePages) => panel.setMeta(tab, { page, visiblePages })} />
        </div>
        {full && live && <FloatingBox grow={moved}><FloatingComposer threadId={threadId} artifact={a} /></FloatingBox>}
      </div>
    </ArtifactActionScope>
  );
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

function Row({ a, onClick, disabled }: { a: ArtifactSummary; onClick: () => void; disabled?: boolean }) {
  const pages = a.kind === "pdf" ? (a as { metadata?: { pages?: number } }).metadata?.pages : undefined;
  return (
    <button type="button" onClick={onClick} disabled={disabled} className="flex w-full items-center gap-2 rounded-md px-2 py-2 text-left text-sm hover:bg-slate-100 disabled:opacity-50 dark:hover:bg-raised">
      <ArtifactIcon kind={a.kind} />
      <span className="min-w-0 flex-1 truncate">{a.title}</span>
      {pages ? <span className="shrink-0 text-xs text-slate-500 dark:text-muted">{pages} p.</span> : null}
      <span className="shrink-0 text-xs text-slate-500 dark:text-muted">{a.project_id ? "Proyecto" : "General"}</span>
    </button>
  );
}

// AddArtifact searches the artifacts of the project and the general ones, or
// creates a document in the thread's project.
function AddArtifact({ threadId, projectId, linked, onAdded }: { threadId: string; projectId: string | null; linked: ArtifactSummary[]; onAdded: (id: string) => void }) {
  const [text, setText] = useState("");
  const found = useArtifacts({ q: text.trim() });
  const options = (found.data ?? []).filter((a) => (!a.project_id || !projectId || a.project_id === projectId) && !linked.some((l) => l.id === a.id));
  const link = useCall(async (id: string) => { await api.artifacts.link(threadId, id); return id; }, { onSuccess: onAdded });
  const create = useCall(async (kind: "document" | "whiteboard" | "app") => {
    const defaultTitle = kind === "whiteboard" ? "Pizarra sin título" : kind === "app" ? "App sin título" : "Documento sin título";
    const defaultBody = kind === "app"
      ? `export default function App() {\n  return (\n    <div style={{ padding: 16 }}>\n      <h2>Nueva app</h2>\n      <p>Pide al agente que construya la aplicación aquí.</p>\n    </div>\n  );\n}\n`
      : "";
    return (await api.artifacts.create({ kind, title: text.trim() || defaultTitle, body: defaultBody, project_id: projectId, thread_id: threadId })).id;
  }, { onSuccess: onAdded });
  const busy = link.isPending || create.isPending;
  return (
    <div className="space-y-2">
      <Input autoFocus value={text} onChange={(e) => setText(e.target.value)} placeholder="Buscar o titular uno nuevo…" aria-label="Buscar artefactos" />
      <div className="flex flex-wrap gap-2">
        <Button onClick={() => create.mutate("document")} disabled={busy}><Icon icon={Plus} className="size-4" />Crear documento{text.trim() && ` «${text.trim()}»`}</Button>
        <Button variant="ghost" onClick={() => create.mutate("whiteboard")} disabled={busy}><ArtifactIcon kind="whiteboard" />Crear pizarra</Button>
        <Button variant="ghost" onClick={() => create.mutate("app")} disabled={busy}><ArtifactIcon kind="app" />Crear app</Button>
      </div>
      <ErrorText error={found.error ?? link.error ?? create.error} />
      <ul className="space-y-1">{options.map((a) => <li key={a.id}><Row a={a} onClick={() => link.mutate(a.id)} disabled={busy} /></li>)}</ul>
    </div>
  );
}
