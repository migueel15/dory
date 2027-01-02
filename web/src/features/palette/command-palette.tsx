import { Archive, ArrowBendUpLeft, ArrowCircleUp, Brain, ChartBar, Command, Compass, Cpu, Desktop, Files, FlowArrow, FolderSimple, FolderSimplePlus, Gear, GitBranch, GitPullRequest, HardDrives, House, Kanban, Lightbulb, Lightning, ListChecks, Microphone, Moon, PencilSimpleLine, Plugs, PushPin, PushPinSlash, SidebarSimple, SquaresFour, StopCircle, Sun, TextAa, TextT, type IconProps } from "@phosphor-icons/react";
import { canBeCaptain, isCaptain } from "../thread/captain";
import { showPanelTab } from "../thread/side-panel";
import { useQueryClient } from "@tanstack/react-query";
import { useLocation, useNavigate, useParams } from "@tanstack/react-router";
import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState, type ComponentType } from "react";
import { qk } from "../../api/queries/keys";
import { useInterrupt, useThreadAction, useThreadList } from "../../api/queries/threads";
import { askConfirm, askPrompt } from "../../components/confirm";
import { available, commands, runCommand, useCommand, useShortcuts, type CommandId } from "../../components/shortcuts";
import { startFakeUpdate } from "../../lib/fake-update";
import { events, useEmitter } from "../../lib/store";
import { getNewThreadDraft, joinDraft, saveNewThreadDraft } from "../../lib/thread-drafts";
import { NewProject } from "../../pages/projects";
import { useProject } from "../../project";
import { setTheme } from "../../theme";
import { IdeaModal } from "../composer/capture";
import { formatChord } from "../composer/dictation-shortcut";
import { useArchiveFlow } from "../thread/thread-menu";
import { glyph, type Category, type Entry, type Go, type Group } from "./entries";
import { Palette } from "./palette";

const AutomationForm = lazy(() => import("../automations/automation-form").then((m) => ({ default: m.AutomationForm })));
const NewArtifactModal = lazy(() => import("../../pages/artifacts").then((m) => ({ default: m.NewArtifactModal })));

type Dialog = "idea" | "project" | "automation" | "artifact";

// CommandPalette opens with Ctrl+K (Cmd+K on macOS), or from the button of the
// sidebar. It is the one search of the app, and the essential actions start here.
export function CommandPalette() {
  const [open, setOpen] = useState<Category>();
  const [dialog, setDialog] = useState<Dialog>();
  const navigate = useNavigate();
  const project = useProject();
  useEmitter(events.commandsOpen, () => setOpen("all"));
  useCommand("palette", () => setOpen((o) => (o ? undefined : "all")));
  useCommand("search-threads", () => setOpen("threads"));
  useCommand("new-idea", () => { setOpen(undefined); setDialog("idea"); });
  const close = useCallback(() => setOpen(undefined), []);
  const done = () => setDialog(undefined);
  return (
    <>
      {open && <OpenPalette initial={open} onClose={close} onDialog={setDialog} />}
      {dialog === "idea" && <IdeaModal onClose={done} />}
      {dialog === "project" && <NewProject onClose={done} onCreated={(p) => { done(); void navigate({ to: "/projects/$id", params: { id: p.id } }); }} />}
      <Suspense fallback={null}>
        {dialog === "automation" && <AutomationForm onClose={done} />}
        {dialog === "artifact" && <NewArtifactModal projectId={project || null} onClose={done} onCreated={(id) => { done(); void navigate({ to: "/artifacts/$id", params: { id } }); }} />}
      </Suspense>
    </>
  );
}

const SHORTCUT_ICONS: Partial<Record<CommandId, ComponentType<IconProps>>> = {
  model: Cpu, plan: ListChecks, branch: GitBranch, project: FolderSimple, "thread-list": SidebarSimple, "thread-panel": SquaresFour,
};
// The ones that are not in the list of commands on screen: the palette itself and those with their own entry.
const OWN: readonly CommandId[] = ["palette", "search-threads", "new-thread", "new-idea", "dictation"];

// OpenPalette knows what can be done from the current view. It only exists while the palette is open.
function OpenPalette({ initial, onClose, onDialog }: { initial: Category; onClose: () => void; onDialog: (d: Dialog) => void }) {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const project = useProject();
  const qc = useQueryClient();
  const get = useShortcuts();
  const focused = useRef(document.activeElement instanceof HTMLElement ? document.activeElement : null);
  useEffect(() => () => { if (!document.activeElement || document.activeElement === document.body) focused.current?.focus(); }, []);

  // Drafts are kept on their own, except in the box of an artifact.
  const go = useCallback<Go>(async (to) => {
    if (document.querySelector('[data-unsaved-draft="true"]') && !await askConfirm("¿Salir sin enviar el mensaje? Se pierde lo que has escrito.", "Salir")) return;
    void navigate(to);
  }, [navigate]);
  const newThread = useCallback((text: string) => {
    if (pathname === "/threads") { events.newThreadText.emit(text); return; }
    const draft = getNewThreadDraft();
    if (text) saveNewThreadDraft({ text: joinDraft(draft?.text ?? "", text), project: draft?.project ?? project });
    void go({ to: "/threads" });
  }, [pathname, project, go]);

  const thread = useThreadEntries();
  const keysOf = (id: CommandId) => formatChord(get(id));
  const onScreen = commands.filter((c) => !OWN.includes(c.id) && available(c.id)).map((c) => `${c.id}|${keysOf(c.id)}`).join("\n");
  const newThreadKeys = keysOf("new-thread"), ideaKeys = keysOf("new-idea"), dictationKeys = keysOf("dictation");
  const actions = useMemo<Group[]>(() => {
    const act = (id: string, title: string, icon: ComponentType<IconProps>, run: () => void, more?: Partial<Entry>): Entry => ({ id: `action:${id}`, title, icon: glyph(icon), run, ...more });
    const to = (path: string, title: string, icon: ComponentType<IconProps>) => act(`go:${path}`, title, icon, () => go({ to: path }), { keywords: "ir a" });
    const writing = focused.current?.matches("textarea, input, [contenteditable=true]");
    return [
      { id: "thread-actions", label: "Este hilo", category: "actions", entries: thread },
      { id: "actions", label: "Acciones", category: "actions", entries: [
        act("new-thread", "Nuevo hilo", PencilSimpleLine, () => newThread(""), { keys: newThreadKeys, keywords: "crear chat" }),
        act("new-captain", "Nuevo capitán", Compass, () => newThread("/captain "), { keywords: "crear capitan orquestador tripulacion" }),
        act("new-idea", "Nueva idea", Lightbulb, () => onDialog("idea"), { keys: ideaKeys, keywords: "crear tarea" }),
        act("new-artifact", "Nuevo artefacto", Files, () => onDialog("artifact"), { keywords: "crear documento pizarra app" }),
        act("new-automation", "Nueva automatización", FlowArrow, () => onDialog("automation"), { keywords: "crear regla" }),
        act("new-project", "Nuevo proyecto", FolderSimplePlus, () => onDialog("project"), { keywords: "crear añadir repositorio clonar" }),
        ...onScreen.split("\n").filter(Boolean).map((line) => {
          const [id, keys] = line.split("|") as [CommandId, string];
          return act(id, commands.find((c) => c.id === id)!.label, SHORTCUT_ICONS[id] ?? Command, () => { runCommand(id); }, { keys });
        }),
        ...(writing ? [act("dictation", "Dictado", Microphone, () => dictate(focused.current, get("dictation")), { keys: dictationKeys })] : []),
        act("light", "Tema claro", Sun, () => setTheme("light"), { keywords: "apariencia modo" }),
        act("dark", "Tema oscuro", Moon, () => setTheme("dark"), { keywords: "apariencia modo" }),
        act("system", "Tema del sistema", Desktop, () => setTheme("system"), { keywords: "apariencia modo" }),
        ...(import.meta.env.DEV ? [act("fake-update", "Simular actualización", ArrowCircleUp, () => { startFakeUpdate(); void qc.invalidateQueries({ queryKey: qk.meshUpdate() }); }, { keywords: "desarrollo descarga versión" })] : []),
      ] },
      { id: "go", label: "Ir a", category: "actions", entries: [
        to("/threads", "Inicio", House), to("/tasks", "Tareas", Kanban), to("/github", "GitHub", GitPullRequest), to("/projects", "Proyectos", FolderSimple),
        to("/artifacts", "Artefactos", Files), to("/usage", "Uso", ChartBar), to("/environments", "Entornos", HardDrives), to("/memories", "Memorias", Brain),
        to("/skills", "Skills", Lightning), to("/connectors", "Conectores", Plugs), to("/instructions", "Instrucciones", TextAa),
        act("settings", "Ajustes", Gear, () => events.openSettings.emit({ section: "appearance" }), { keywords: "ir a configuración preferencias" }),
      ] },
    ];
  }, [thread, go, newThread, onDialog, get, qc, onScreen, newThreadKeys, ideaKeys, dictationKeys]);
  return <Palette initial={initial} go={go} actions={actions} onNewThread={newThread} onClose={onClose} />;
}

// dictate starts the dictation in the field the user was writing in.
function dictate(target: HTMLElement | null, chord: ReturnType<ReturnType<typeof useShortcuts>>) {
  window.setTimeout(() => {
    if (!target?.isConnected) return;
    target.focus();
    target.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, code: chord.code, key: chord.code.replace(/^(Key|Digit)/, "").toLowerCase(), ctrlKey: chord.ctrl, altKey: chord.alt, shiftKey: chord.shift, metaKey: chord.meta }));
  }, 0);
}

// useThreadEntries are the actions of the open thread. They keep working after
// the palette closes: each one is a single request, with its own question before.
function useThreadEntries(): Entry[] {
  const { threadId = "" } = useParams({ strict: false }) as { threadId?: string };
  const qc = useQueryClient();
  const live = useThreadList("active", { staleTime: 60_000, retry: false }).data;
  const archived = useThreadList("archived", { staleTime: 60_000, retry: false }).data;
  const t = useMemo(() => (threadId ? [...(live ?? []), ...(archived ?? [])].find((x) => x.id === threadId) : undefined), [threadId, live, archived]);
  const refresh = () => { void qc.invalidateQueries({ queryKey: qk.thread(threadId) }); void qc.invalidateQueries({ queryKey: qk.threads() }); };
  const act = useThreadAction(threadId, { onSuccess: refresh });
  const stop = useInterrupt({ onSettled: refresh });
  const flow = useArchiveFlow(t);
  const latest = useRef({ act, stop, flow });
  latest.current = { act, stop, flow };
  return useMemo(() => {
    if (!t) return [];
    const entry = (id: string, title: string, icon: ComponentType<IconProps>, run: () => void): Entry => ({ id: `thread-action:${id}`, title, icon: glyph(icon), keywords: "hilo", run });
    const send = (action: "pin" | "unpin" | "unarchive") => () => latest.current.act.mutate({ action });
    if (t.archived_at) return [entry("unarchive", "Desarchivar hilo", ArrowBendUpLeft, send("unarchive"))];
    const rename = async () => {
      const { act: save } = latest.current;
      const title = (await askPrompt("Nuevo nombre del hilo", t.title, "Renombrar"))?.trim();
      if (title && title !== t.title) save.mutate({ action: "rename", title });
    };
    return [
      ...(t.status === "working" ? [entry("stop", "Detener el turno", StopCircle, () => latest.current.stop.mutate(t.id))] : []),
      entry("rename", "Renombrar hilo", TextT, () => void rename()),
      t.pinned_at ? entry("unpin", "Desfijar hilo", PushPinSlash, send("unpin")) : entry("pin", "Fijar hilo", PushPin, send("pin")),
      ...(t.parent_id ? [] : [entry("archive", "Archivar hilo", Archive, () => latest.current.flow.archive())]),
      ...(isCaptain(t) ? [
        entry("open-crew", "Abrir tripulación", Compass, () => showPanelTab(t.id, "crew")),
        entry("demote-captain", "Quitar rol de capitán", Compass, () => {
          void askConfirm("¿Quitar el rol de capitán? Sus hilos volverán a la barra lateral.", "Quitar rol", false)
            .then((ok) => { if (ok) latest.current.act.mutate({ action: "set_captain", captain: false }); });
        }),
      ] : []),
      ...(canBeCaptain(t) ? [entry("promote-captain", "Convertir en capitán", Compass, () => latest.current.act.mutate({ action: "set_captain", captain: true }))] : []),
      ...(t.captain_id ? [entry("leave-captain", "Sacar del capitán", Compass, () => latest.current.act.mutate({ action: "assign_captain", captain_id: "" }))] : []),
    ];
  }, [t]);
}
