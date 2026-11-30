import type { FsEntry, FsStatusEntry } from "../../api/types.gen.js";

const PRIORITY: Record<string, number> = {
  U: 6,
  D: 5,
  M: 4,
  R: 3,
  A: 2,
  "?": 1,
};

export function strongerStatus(a: string | undefined, b: string): string {
  if (!a) return b;
  return (PRIORITY[b] ?? 0) > (PRIORITY[a] ?? 0) ? b : a;
}

/** Map of file path -> git status code. */
export function buildStatusMap(entries: FsStatusEntry[]): Map<string, FsStatusEntry> {
  const map = new Map<string, FsStatusEntry>();
  for (const e of entries) {
    map.set(e.path, e);
  }
  return map;
}

/**
 * Aggregates the strongest git status code for every ancestor directory
 * of modified files (e.g. "src/api/foo.ts" -> "src/api" and "src").
 */
export function buildFolderStatusMap(entries: FsStatusEntry[]): Map<string, string> {
  const map = new Map<string, string>();
  for (const e of entries) {
    const parts = e.path.split("/");
    for (let i = 1; i < parts.length; i++) {
      const dir = parts.slice(0, i).join("/");
      map.set(dir, strongerStatus(map.get(dir), e.code));
    }
  }
  return map;
}

export function sortEntries(entries: FsEntry[]): FsEntry[] {
  return [...entries].sort((a, b) => {
    const aDir = a.kind === "dir";
    const bDir = b.kind === "dir";
    if (aDir !== bDir) return aDir ? -1 : 1;
    const al = a.name.toLowerCase();
    const bl = b.name.toLowerCase();
    if (al !== bl) return al < bl ? -1 : 1;
    return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
  });
}

export function filterEntriesByName(entries: FsEntry[], query: string): FsEntry[] {
  const q = query.trim().toLowerCase();
  if (!q) return entries;
  return entries.filter((e) => e.name.toLowerCase().includes(q) || e.path.toLowerCase().includes(q));
}

export function filterStatusEntries(entries: FsStatusEntry[], query: string): FsStatusEntry[] {
  const q = query.trim().toLowerCase();
  if (!q) return entries;
  return entries.filter((e) => e.path.toLowerCase().includes(q));
}

export function parentDir(path: string): string {
  const idx = path.lastIndexOf("/");
  return idx === -1 ? "" : path.slice(0, idx);
}

export function baseName(path: string): string {
  const idx = path.lastIndexOf("/");
  return idx === -1 ? path : path.slice(idx + 1);
}

export function statusColorClass(code: string | undefined): string {
  switch (code) {
    case "M":
      return "text-amber-600 dark:text-amber-400";
    case "A":
    case "?":
      return "text-emerald-600 dark:text-emerald-400";
    case "R":
      return "text-sky-600 dark:text-sky-400";
    case "D":
      return "text-rose-600 dark:text-rose-400";
    case "U":
      return "text-red-600 font-bold dark:text-red-400";
    default:
      return "";
  }
}
