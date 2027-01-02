import { Archive, ArrowBendUpLeft, Compass, Folder, PushPin, PushPinSlash, TextT, Trash } from "@phosphor-icons/react";
import { canAssignToCaptain, canBeCaptain, isCaptain } from "./captain";
import { Icon } from "../../components/icon";
import { useContext } from "react";
import { GroupMenu } from "./named-groups";
import { useQueryClient } from "@tanstack/react-query";
import { suppressTitleAnimation } from "../../components/animated-title";
import { useLocation, useNavigate, useParams } from "@tanstack/react-router";
import { useState,type MouseEvent } from "react";
import {
  type ArchiveGroupResult, type Thread, type ThreadActionBody, type ThreadActionResponse,
} from "../../api/client";
import { qk } from "../../api/queries/keys";
import { useProjects } from "../../api/queries/hooks";
import { useThreadAction, useThreadList } from "../../api/queries/threads";
import { askConfirm, askConfirmWithOption } from "../../components/confirm";
import { ContextMenu, type ContextAction } from "../../components/context-menu";
import { ProjectIcon } from "../../components/project-icon";
import { threadMode } from "../../thread-mode";

type MenuThread = Thread & { worktree?: string };

// deletesWorktree says whether archiving the thread removes its worktree: only
// a code thread with one is asked, and its subagents always keep theirs.
const worktreeAtRisk = (t: MenuThread) =>
  threadMode(t) !== "chat" && ("worktree" in t ? !!t.worktree : !!t.project_id && !!t.branch);

// activeMessage tells what stopping the runs of a group means.
function activeMessage(group: ArchiveGroupResult) {
  const turns = group.active_count === 1 ? "1 turno activo" : `${group.active_count} turnos activos`;
  const parent = group.includes_parent ? " (incluido el hilo padre)" : "";
  return `Hay ${turns}${parent} que se detendrán al archivar. ¿Detenerlos y archivar igualmente?`;
}

// failureMessage lists what a partial archival could not close.
function failureMessage(group: ArchiveGroupResult) {
  const failed = group.failed ?? [];
  const lines = failed.map((f) => `«${f.title || f.thread_id}»: ${f.error}`).join("\n");
  const pending = group.pending?.length ? " El hilo padre sigue abierto." : "";
  return `No se pudieron archivar ${failed.length} hilo${failed.length === 1 ? "" : "s"}.${pending}\n${lines}`;
}

// useArchiveFlow archives a thread with its subagents, only its subagents, or
// one child on its own. It asks before stopping active turns and retries a
// partial failure where it stopped, without repeating what went through.
export function useArchiveFlow(t: MenuThread | undefined) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { threadId } = useParams({ strict: false }) as { threadId?: string };
  const act = useThreadAction(t?.id ?? "");
  const deletesWorktree = !!t && worktreeAtRisk(t);

  const refresh = () => {
    if (!t) return;
    qc.invalidateQueries({ queryKey: qk.thread(t.id) });
    qc.invalidateQueries({ queryKey: qk.threadChildren(t.id) });
    if (t.parent_id) qc.invalidateQueries({ queryKey: qk.threadChildren(t.parent_id) });
    qc.invalidateQueries({ queryKey: qk.threads() });
  };

  const leaveIfArchived = (res: ThreadActionResponse, scope: "thread" | "subagents") => {
    if (scope !== "thread" || !threadId || threadId !== t?.id) return;
    if (!res.archived_at || res.archive?.needs_confirmation) return;
    if (res.archive?.pending?.includes(t.id)) return;
    navigate({ to: "/threads" });
  };

  // run sends the action and follows the server's answer: confirm stopping the
  // active turns it lists, then offer a retry when part of the group failed.
  const run = async (scope: "thread" | "subagents", keepWorktree: boolean): Promise<void> => {
    if (!t) return;
    const action = scope === "thread" ? "archive" : "archive_subagents";
    let body: ThreadActionBody = { action, keep_worktree: keepWorktree };
    try {
      let res = await act.mutateAsync(body);
      // A new turn may appear while the user decides, so confirm every round.
      while (res.archive?.needs_confirmation) {
        const group = res.archive;
        const ok = await askConfirm(activeMessage(group), "Detener y archivar");
        if (!ok) {
          refresh();
          return;
        }
        body = { ...body, allow_interrupt: true, expected_active_ids: group.active_ids ?? [] };
        res = await act.mutateAsync(body);
      }
      refresh();
      const group = res.archive;
      if (group?.failed?.length) {
        if (await askConfirm(failureMessage(group), "Reintentar", false)) return run(scope, keepWorktree);
        return;
      }
      leaveIfArchived(res, scope);
    } catch {
      // The error stays in act.error, which the caller shows.
      refresh();
    }
  };

  // archive closes the thread and its subagents, after confirming the worktree
  // deletion when it applies.
  const archive = () => {
    if (!t) return;
    if (!deletesWorktree) return void run("thread", true);
    askConfirm("¿Archivar el hilo? Se borra su worktree. También se archivan sus subagentes.", "Archivar")
      .then((ok) => { if (ok) void run("thread", false); });
  };
  // archiveSubagents closes only the children, which keep their worktrees.
  const archiveSubagents = () => void run("subagents", true);
  // archiveChild closes one child, untouched from its parent and siblings.
  const archiveChild = () => void run("thread", true);

  return { archive, archiveSubagents, archiveChild, deletesWorktree, pending: act.isPending, error: act.error };
}

// withExtra puts what only one caller offers before the actions of every thread, apart from them.
const withExtra = (extra: ContextAction[] | undefined, actions: ContextAction[]) =>
  extra?.length ? [...extra, ...actions.map((a, i) => (i ? a : { ...a, separated: true }))] : actions;

// useThreadMenu opens, on right click, the actions of a thread: pin or unpin,
// archive it with its subagents, or archive only the subagents. The thread
// header and the side list share it. extra goes first, for what only the caller offers.
export function useThreadMenu(
  t: (Thread & { worktree?: string }) | undefined,
  o: { hasChildren?: boolean; child?: boolean; onRename?: () => void; extra?: ContextAction[] } = {},
) {
  const groupMenu = useContext(GroupMenu);
  const flow = useArchiveFlow(t);
  const qc = useQueryClient();
  const projects = useProjects();
  const allThreads = useThreadList("active", { staleTime: 60_000, retry: false }).data;
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const [at, setAt] = useState<{ x: number; y: number } | null>(null);
  const act = useThreadAction(t?.id ?? "", {
    onSuccess: () => {
      if (!t) return;
      qc.invalidateQueries({ queryKey: qk.thread(t.id) });
      qc.invalidateQueries({ queryKey: qk.threads() });
      qc.invalidateQueries({ queryKey: qk.threadCaptain(t.id) });
      if (t.captain_id) qc.invalidateQueries({ queryKey: qk.threadCaptain(t.captain_id) });
    },
  });
  const open = (e: MouseEvent) => { if (!t) return; e.preventDefault(); setAt({ x: e.clientX, y: e.clientY }); };
  // From a control, for a tap: under its left edge. A second tap closes it.
  const toggleFrom = (el: HTMLElement) => { if (!t) return; if (at) return setAt(null); const r = el.getBoundingClientRect(); setAt({ x: r.left, y: r.bottom + 4 }); };
  const unarchive = () => act.mutate({ action: "unarchive" });
  const unpin = () => act.mutate({ action: "unpin" });
  const renameTo = (title: string) => {
    const trimmed = title.trim();
    if (t && trimmed && trimmed !== t.title) {
      suppressTitleAnimation(t.id, trimmed);
      qc.setQueryData<Thread[]>(qk.threads(), old => old?.map(item => item.id === t.id ? { ...item, title: trimmed } : item));
      qc.setQueryData<Thread[]>(qk.threads("archived"), old => old?.map(item => item.id === t.id ? { ...item, title: trimmed } : item));
      qc.setQueryData<Thread>(qk.thread(t.id), old => old ? { ...old, title: trimmed } : old);
      act.mutate({ action: "rename", title: trimmed });
    }
  };
  const rename = () => {
    if (!t) return;
    o.onRename?.();
  };
  const remove = async () => {
    if (!t) return;
    // The scratch folder of a thread without project always goes with it.
    const scratch = "worktree" in t && !!t.worktree?.endsWith(`/scratch/${t.id}`);
    const hasWorktree = !o.child && !t.side_of && !scratch && (!!t.worktree || flow.deletesWorktree);
    const subNote = !o.child && (o.hasChildren || !t.parent_id) ? " También se eliminarán sus subagentes." : "";
    const msg = `¿Eliminar el hilo permanentemente? Se borrará de todos los nodos, con sus imágenes, vídeos y archivos propios, y no se puede deshacer.${subNote}`;
    let keepWorktree = true;
    if (hasWorktree) {
      const res = await askConfirmWithOption(msg, "Eliminar también su worktree y cambios locales", "Eliminar", true);
      if (!res) return;
      keepWorktree = !res.checked;
    } else {
      const ok = await askConfirm(msg, "Eliminar");
      if (!ok) return;
    }
    try {
      await act.mutateAsync({ action: "delete", keep_worktree: keepWorktree });
      qc.invalidateQueries({ queryKey: qk.threads() });
      qc.invalidateQueries({ queryKey: qk.threads("archived") });
      if (pathname === `/threads/${t.id}`) navigate({ to: "/threads" });
    } catch {
      // The error stays in act.error.
    }
  };
  // A child archives without touching its worktree, parent and siblings.
  const archive = o.child ? flow.archiveChild : flow.archive;
  const showSubagents = !!t && !t.archived_at && (o.hasChildren || !t.parent_id);
  const deletesWorktree = !o.child && flow.deletesWorktree;
  const offline = !!t?.state_stale;
  const offlineReason = offline ? "El entorno no está conectado" : undefined;
  const hasWorkspace = !!t && !!(t.project_id || t.branch || t.worktree);
  const otherProjects = (projects.data ?? []).filter((p) => p.id !== t?.project_id);
  const moveDisabledReason = !t ? undefined
    : offline ? offlineReason
    : t.mode === "chat" ? "Los hilos en modo chat no tienen proyecto ni repositorio"
    : hasWorkspace ? undefined
    : t.status === "working" ? "Espera a que termine el turno actual para mover el hilo"
    : !(projects.data?.length) ? "No hay proyectos disponibles"
    : undefined;
  const continueInProject = async (projectId: string) => {
    if (!t) return;
    try {
      const created = await act.mutateAsync({ action: "continue_project", project_id: projectId });
      qc.invalidateQueries({ queryKey: qk.threads() });
      navigate({ to: "/threads/$threadId", params: { threadId: created.id } });
    } catch {
      // The error stays in act.error.
    }
  };
  const projectAction = !o.child && t && !t.archived_at
    ? hasWorkspace && t.mode !== "chat"
      ? {
          label: "Continuar en otro proyecto", icon: <Icon icon={Folder} className="size-4" />,
          disabled: offline || otherProjects.length === 0,
          title: offline ? offlineReason : otherProjects.length === 0 ? "No hay otros proyectos disponibles" : "Crea un hilo nuevo en otro proyecto enlazado a este, sin tocar su worktree",
          children: offline || otherProjects.length === 0
            ? undefined
            : otherProjects.map((p) => ({
                label: p.name,
                icon: <ProjectIcon project={p} className="size-4" />,
                run: () => void continueInProject(p.id),
              })),
        }
      : {
          label: "Mover a proyecto", icon: <Icon icon={Folder} className="size-4" />,
          disabled: !!moveDisabledReason,
          title: moveDisabledReason,
          children: moveDisabledReason
            ? undefined
            : (projects.data ?? []).map((p) => ({
                label: p.name,
                icon: <ProjectIcon project={p} className="size-4" />,
                run: () => act.mutate({ action: "move_project", project_id: p.id }),
              })),
        }
    : null;
  const captains = (allThreads ?? []).filter((x) => !x.archived_at && isCaptain(x) && x.id !== t?.captain_id);
  const captainActions: ContextAction[] = t && !t.archived_at ? [
    ...(isCaptain(t) ? [{
      label: "Quitar rol de capitán",
      icon: <Icon icon={Compass} className="size-4" />,
      disabled: offline,
      title: offlineReason,
      run: () => {
        void askConfirm("¿Quitar el rol de capitán? Sus hilos volverán a la barra lateral.", "Quitar rol", false)
          .then((ok) => { if (ok) act.mutate({ action: "set_captain", captain: false }); });
      },
    }] : []),
    ...(canBeCaptain(t) ? [{
      label: "Convertir en capitán",
      icon: <Icon icon={Compass} className="size-4" />,
      disabled: offline,
      title: offlineReason,
      run: () => act.mutate({ action: "set_captain", captain: true }),
    }] : []),
    ...(t.captain_id ? [{
      label: "Sacar del capitán",
      icon: <Icon icon={Compass} className="size-4" />,
      disabled: offline,
      title: offlineReason,
      run: () => act.mutate({ action: "assign_captain", captain_id: "" }),
    }] : []),
    ...(canAssignToCaptain(t) && captains.length > 0 ? [{
      label: "Mover a capitán",
      icon: <Icon icon={Compass} className="size-4" />,
      disabled: offline,
      title: offlineReason,
      children: captains.map((c) => ({
        label: c.title || "Capitán",
        icon: <Icon icon={Compass} className="size-4" />,
        run: () => {
          act.mutate({ action: "assign_captain", captain_id: c.id });
          qc.invalidateQueries({ queryKey: qk.threadCaptain(c.id) });
        },
      })),
    }] : []),
  ] : [];
  const menu = at && t ? (
    <ContextMenu x={at.x} y={at.y} label="Acciones del hilo" onClose={() => setAt(null)} actions={withExtra(o.extra,
      t.archived_at
        ? [
            { label: "Desarchivar", icon: <Icon icon={ArrowBendUpLeft} className="size-4" />, run: unarchive },
            { label: "Eliminar", icon: <Icon icon={Trash} className="size-4" />, run: () => void remove(), danger: true, separated: true },
          ]
        : [
            ...(o.onRename ? [{ label: "Renombrar", icon: <Icon icon={TextT} className="size-4" />, run: rename }] : []),
            { label: t.pinned_at ? "Desfijar" : "Fijar", icon: t.pinned_at ? <Icon icon={PushPinSlash} /> : <Icon icon={PushPin} />, run: () => act.mutate({ action: t.pinned_at ? "unpin" : "pin" }) },
            { label: "Archivar", icon: <Icon icon={Archive} className="size-4" />, run: archive, disabled: offline, title: offlineReason },
            ...captainActions,
            ...groupMenu(t.id),
            ...(projectAction ? [projectAction] : []),
            { label: "Eliminar", icon: <Icon icon={Trash} className="size-4" />, run: () => void remove(), danger: true, separated: true, disabled: offline, title: offlineReason },
          ])
    } />
  ) : null;
  return {
    open, toggleFrom, opened: !!at, menu, archive, archiveSubagents: flow.archiveSubagents, unarchive, unpin, renameTo, deletesWorktree,
    pending: act.isPending || flow.pending, error: act.error ?? flow.error,
  };
}
