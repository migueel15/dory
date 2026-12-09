import { useQueryClient } from "@tanstack/react-query";
import { useNavigate,useParams } from "@tanstack/react-router";
import { useState,type MouseEvent } from "react";
import { type Thread } from "../../api/client";
import { qk } from "../../api/queries/keys";
import { useThreadAction } from "../../api/queries/threads";
import { askConfirm } from "../../components/confirm";
import { ContextMenu } from "../../components/context-menu";
import { threadMode } from "../../thread-mode";

// useThreadMenu opens, on right click, the actions of a thread: pin or unpin
// and archive. The thread header and the side list share it.
export function useThreadMenu(t: (Thread & { worktree?: string }) | undefined) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { threadId } = useParams({ strict: false }) as { threadId?: string };
  const [at, setAt] = useState<{ x: number; y: number } | null>(null);
  const act = useThreadAction(t?.id ?? "", {
    onSuccess: (_, action) => {
      qc.invalidateQueries({ queryKey: qk.thread(t!.id) });
      qc.invalidateQueries({ queryKey: qk.threads() });
      if (action.action === "archive" && threadId === t!.id) navigate({ to: "/threads" });
    },
  });
  const open = (e: MouseEvent) => { if (!t) return; e.preventDefault(); setAt({ x: e.clientX, y: e.clientY }); };
  const unarchive = () => act.mutate({ action: "unarchive" });
  const deletesWorktree = !!t && threadMode(t) !== "chat" && ("worktree" in t ? !!t.worktree : !!t.project_id && !!t.branch);
  const archive = () => {
    if (deletesWorktree) {
      askConfirm("¿Archivar el hilo? Se borra su worktree.", "Archivar").then((ok) => ok && act.mutate({ action: "archive" }));
    } else {
      act.mutate({ action: "archive" });
    }
  };
  const menu = at && t ? (
    <ContextMenu x={at.x} y={at.y} label="Acciones del hilo" onClose={() => setAt(null)} actions={
      t.archived_at
        ? [{ label: "Desarchivar", run: unarchive }]
        : [
            { label: t.pinned_at ? "Desfijar" : "Fijar", run: () => act.mutate({ action: t.pinned_at ? "unpin" : "pin" }) },
            { label: deletesWorktree ? "Archivar (borra su worktree)" : "Archivar", run: archive },
          ]
    } />
  ) : null;
  return { open, menu, archive, unarchive, deletesWorktree, error: act.error };
}
