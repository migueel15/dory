// Hooks of the trash, shared by the mesh, and of the space each node takes.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { get, req } from "../http";
import type { MaintenanceReport, Target, Trash } from "../types.gen";

const trashKey = ["trash"] as const;
const reportKey = (node: string) => ["maintenance", node] as const;

export const useTrash = () => useQuery({ queryKey: trashKey, queryFn: () => get<Trash>("/trash") });

export type TrashAction = { restore: Target } | { purge: Target[] } | { empty: true } | { days: number };

export function useTrashAction() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (a: TrashAction) =>
      "restore" in a ? req<Trash>("POST", "/trash/restore", a.restore)
        : "days" in a ? req<Trash>("PUT", "/trash/retention", a)
          : req<Trash>("POST", "/trash/purge", "empty" in a ? { all: true } : { items: a.purge }),
    onSuccess: (trash) => {
      qc.setQueryData(trashKey, trash);
      qc.invalidateQueries({ queryKey: ["maintenance"] });
    },
  });
}

export const useMaintenance = (node: string) =>
  useQuery({ queryKey: reportKey(node), queryFn: () => get<MaintenanceReport>(`/nodes/${node}/maintenance`), staleTime: 30_000, retry: false });

export type MaintenanceAction = "compact" | "attachments" | "worktrees";

export function useMaintenanceAction(node: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (action: MaintenanceAction) => req<MaintenanceReport>("POST", `/nodes/${node}/maintenance/${action}`),
    onSuccess: (report) => qc.setQueryData(reportKey(node), report),
  });
}
