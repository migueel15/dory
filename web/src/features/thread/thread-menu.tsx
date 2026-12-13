import { useQueryClient } from "@tanstack/react-query";
import { useNavigate,useParams } from "@tanstack/react-router";
import { useState,type MouseEvent } from "react";
import {
  type ArchiveGroupResult, type Thread, type ThreadActionBody, type ThreadActionResponse,
} from "../../api/client";
import { qk } from "../../api/queries/keys";
import { useThreadAction } from "../../api/queries/threads";
import { askConfirm } from "../../components/confirm";
import { ContextMenu } from "../../components/context-menu";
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
        if (await askConfirm(failureMessage(group), "Reintentar")) return run(scope, keepWorktree);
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

// useThreadMenu opens, on right click, the actions of a thread: pin or unpin,
// archive it with its subagents, or archive only the subagents. The thread
// header and the side list share it.
export function useThreadMenu(
  t: (Thread & { worktree?: string }) | undefined,
  o: { hasChildren?: boolean; child?: boolean } = {},
) {
  const flow = useArchiveFlow(t);
  const qc = useQueryClient();
  const [at, setAt] = useState<{ x: number; y: number } | null>(null);
  const act = useThreadAction(t?.id ?? "", {
    onSuccess: () => {
      if (!t) return;
      qc.invalidateQueries({ queryKey: qk.thread(t.id) });
      qc.invalidateQueries({ queryKey: qk.threads() });
    },
  });
  const open = (e: MouseEvent) => { if (!t) return; e.preventDefault(); setAt({ x: e.clientX, y: e.clientY }); };
  const unarchive = () => act.mutate({ action: "unarchive" });
  // A child archives without touching its worktree, parent and siblings.
  const archive = o.child ? flow.archiveChild : flow.archive;
  const showSubagents = !!t && !t.archived_at && (o.hasChildren || !t.parent_id);
  const deletesWorktree = !o.child && flow.deletesWorktree;
  const menu = at && t ? (
    <ContextMenu x={at.x} y={at.y} label="Acciones del hilo" onClose={() => setAt(null)} actions={
      t.archived_at
        ? [{ label: "Desarchivar", run: unarchive }]
        : [
            { label: t.pinned_at ? "Desfijar" : "Fijar", run: () => act.mutate({ action: t.pinned_at ? "unpin" : "pin" }) },
            { label: deletesWorktree ? "Archivar (borra su worktree)" : "Archivar", run: archive },
            ...(showSubagents ? [{ label: "Archivar subagentes", run: flow.archiveSubagents }] : []),
          ]
    } />
  ) : null;
  return {
    open, menu, archive, archiveSubagents: flow.archiveSubagents, unarchive, deletesWorktree,
    pending: act.isPending || flow.pending, error: act.error ?? flow.error,
  };
}
