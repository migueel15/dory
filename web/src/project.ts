import { useEffect, useMemo, useSyncExternalStore } from "react";
import { useProjects } from "./api/queries/hooks";
import { storage, storageKeys } from "./lib/storage";

// The selected project is global app state: every page filters by it.
// "" means all projects. It is remembered per browser in localStorage.
const KEY = storageKeys.project;
const listeners = new Set<() => void>();
let current = (() => { try { return storage.get(KEY) ?? ""; } catch { return ""; } })();

export function setProject(id: string) {
  current = id;
  try { if (id) storage.set(KEY, id); else storage.remove(KEY); } catch { /* storage unavailable */ }
  listeners.forEach((l) => l());
}

const subscribe = (l: () => void) => { listeners.add(l); return () => listeners.delete(l); };
export const useProject = () => useSyncExternalStore(subscribe, () => current);

// The project just created, until the list brings it: one registered on a peer
// may arrive later, and meanwhile it must already be selectable.
type Created = { id: string; name: string };
let created: Created | undefined;
export function setCreatedProject(p: Created | undefined) {
  created = p;
  listeners.forEach((l) => l());
}

// useProjectList is what the project selectors show: the projects and the one just created.
export function useProjectList() {
  const { data } = useProjects();
  const extra = useSyncExternalStore(subscribe, () => created);
  const listed = !!extra && !!data?.some((p) => p.id === extra.id);
  useEffect(() => { if (listed) setCreatedProject(undefined); }, [listed]);
  return useMemo(() => data && (extra && !listed ? [{ id: extra.id, name: extra.name, icon: "", color: "" }, ...data] : data), [data, extra, listed]);
}
