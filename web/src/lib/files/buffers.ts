import { useSyncExternalStore } from "react";
import { storage, storageKeys } from "../storage.js";

export type FileViewMode = "editor" | "diff";

// FileCursor is a place to go to: a line, or the lines up to end. It stays until
// the editor, which may still be loading, has gone there.
export type FileCursor = { line: number; end?: number; col: number; seq: number };

export type OpenFile = {
  path: string;
  version: string;
  base: string;
  text: string;
  dirty: boolean;
  preview?: boolean;
  loading?: boolean;
  binary?: boolean;
  tooLarge?: boolean;
  readOnly?: boolean;
  size?: number;
  error?: string;
  disk?: { version?: string; removed?: boolean };
  view: FileViewMode;
  cursor?: FileCursor;
};

export type ThreadBuffersState = {
  tabs: string[];
  active: string | null;
  files: Record<string, OpenFile>;
};

const EMPTY: ThreadBuffersState = { tabs: [], active: null, files: {} };

const stores = new Map<string, ThreadBuffersState>();
const listeners = new Set<() => void>();
const recentSaved = new Map<string, { version: string; at: number }>();

function emit() {
  for (const fn of listeners) fn();
}

function persist(threadId: string, state: ThreadBuffersState) {
  storage.setJSON(storageKeys.threadFiles(threadId), {
    tabs: state.tabs,
    active: state.active,
  });
}

function getState(threadId: string): ThreadBuffersState {
  let s = stores.get(threadId);
  if (!s) {
    const saved = storage.getJSON<{ tabs?: string[]; active?: string | null }>(
      storageKeys.threadFiles(threadId),
      {},
    );
    const tabs = Array.isArray(saved.tabs) ? saved.tabs.filter((x) => typeof x === "string") : [];
    const active = typeof saved.active === "string" && tabs.includes(saved.active)
      ? saved.active
      : tabs[0] ?? null;
    const files: Record<string, OpenFile> = {};
    for (const p of tabs) {
      files[p] = {
        path: p,
        version: "",
        base: "",
        text: "",
        dirty: false,
        loading: true,
        view: "editor",
      };
    }
    s = { tabs, active, files };
    stores.set(threadId, s);
  }
  return s;
}

function update(threadId: string, fn: (prev: ThreadBuffersState) => ThreadBuffersState, saveTabs = false) {
  const prev = getState(threadId);
  const next = fn(prev);
  if (next === prev) return;
  stores.set(threadId, next);
  if (saveTabs) persist(threadId, next);
  emit();
}

export const fileBuffers = {
  get: getState,

  subscribe(fn: () => void) {
    listeners.add(fn);
    return () => {
      listeners.delete(fn);
    };
  },

  hasDirty(threadId: string): boolean {
    const s = stores.get(threadId);
    if (!s) return false;
    return s.tabs.some((p) => s.files[p]?.dirty);
  },

  hasAnyDirty(): boolean {
    for (const s of stores.values()) {
      if (s.tabs.some((p) => s.files[p]?.dirty)) return true;
    }
    return false;
  },

  open(threadId: string, path: string, opts?: { preview?: boolean; view?: FileViewMode; line?: number; end?: number; col?: number }) {
    update(
      threadId,
      (prev) => {
        const existing = prev.files[path];
        if (existing) {
          const nextFile: OpenFile = {
            ...existing,
            preview: opts?.preview === false ? false : existing.preview,
            view: opts?.view ?? existing.view,
            cursor: opts?.line
              ? { line: opts.line, end: opts.end, col: opts.col ?? 1, seq: (existing.cursor?.seq ?? 0) + 1 }
              : existing.cursor,
          };
          return {
            ...prev,
            active: path,
            files: { ...prev.files, [path]: nextFile },
          };
        }

        // Replace an existing unedited preview tab if opening in preview mode.
        let tabs = [...prev.tabs];
        const files = { ...prev.files };
        if (opts?.preview) {
          const previewPath = tabs.find((p) => files[p]?.preview && !files[p]?.dirty);
          if (previewPath) {
            const idx = tabs.indexOf(previewPath);
            tabs[idx] = path;
            delete files[previewPath];
          } else {
            tabs.push(path);
          }
        } else {
          tabs.push(path);
        }

        files[path] = {
          path,
          version: "",
          base: "",
          text: "",
          dirty: false,
          preview: opts?.preview ?? false,
          loading: true,
          view: opts?.view ?? "editor",
          cursor: opts?.line ? { line: opts.line, end: opts.end, col: opts.col ?? 1, seq: 1 } : undefined,
        };
        return { tabs, active: path, files };
      },
      true,
    );
  },

  // reached forgets a cursor once the editor is there, so coming back to the tab
  // keeps the place where the user left it.
  reached(threadId: string, path: string, cursor: FileCursor) {
    update(threadId, (prev) => {
      const f = prev.files[path];
      if (!f || f.cursor !== cursor) return prev;
      return { ...prev, files: { ...prev.files, [path]: { ...f, cursor: undefined } } };
    });
  },

  pin(threadId: string, path: string) {
    update(threadId, (prev) => {
      const f = prev.files[path];
      if (!f || !f.preview) return prev;
      return { ...prev, files: { ...prev.files, [path]: { ...f, preview: false } } };
    });
  },

  setActive(threadId: string, path: string) {
    update(
      threadId,
      (prev) => (prev.tabs.includes(path) ? { ...prev, active: path } : prev),
      true,
    );
  },

  reorder(threadId: string, fromPath: string, toPath: string) {
    update(
      threadId,
      (prev) => {
        if (fromPath === toPath) return prev;
        const fromIdx = prev.tabs.indexOf(fromPath);
        const toIdx = prev.tabs.indexOf(toPath);
        if (fromIdx === -1 || toIdx === -1) return prev;
        const tabs = [...prev.tabs];
        tabs.splice(fromIdx, 1);
        tabs.splice(toIdx, 0, fromPath);
        return { ...prev, tabs };
      },
      true,
    );
  },

  close(threadId: string, path: string) {
    update(
      threadId,
      (prev) => {
        if (!prev.tabs.includes(path)) return prev;
        const idx = prev.tabs.indexOf(path);
        const tabs = prev.tabs.filter((p) => p !== path);
        const files = { ...prev.files };
        delete files[path];
        let active = prev.active;
        if (active === path) {
          active = tabs[Math.min(idx, tabs.length - 1)] ?? null;
        }
        return { tabs, active, files };
      },
      true,
    );
  },

  loaded(
    threadId: string,
    path: string,
    data: {
      content: string;
      version: string;
      size: number;
      binary?: boolean;
      tooLarge?: boolean;
      readOnly?: boolean;
    },
    force = false,
  ) {
    update(threadId, (prev) => {
      const f = prev.files[path];
      if (!f) return prev;
      if (f.dirty && !force) {
        if (data.version !== f.version) {
          return {
            ...prev,
            files: { ...prev.files, [path]: { ...f, disk: { version: data.version } } },
          };
        }
        return prev;
      }
      return {
        ...prev,
        files: {
          ...prev.files,
          [path]: {
            ...f,
            version: data.version,
            base: data.content,
            text: data.content,
            dirty: false,
            loading: false,
            binary: data.binary,
            tooLarge: data.tooLarge,
            readOnly: data.readOnly,
            size: data.size,
            error: undefined,
            disk: undefined,
          },
        },
      };
    });
  },

  loadError(threadId: string, path: string, message: string) {
    update(threadId, (prev) => {
      const f = prev.files[path];
      if (!f) return prev;
      return {
        ...prev,
        files: { ...prev.files, [path]: { ...f, loading: false, error: message } },
      };
    });
  },

  edit(threadId: string, path: string, text: string) {
    update(threadId, (prev) => {
      const f = prev.files[path];
      if (!f) return prev;
      const dirty = text !== f.base;
      return {
        ...prev,
        files: {
          ...prev.files,
          [path]: { ...f, text, dirty, preview: false },
        },
      };
    });
  },

  saved(threadId: string, path: string, content: string, version: string) {
    recentSaved.set(`${threadId}:${path}`, { version, at: Date.now() });
    update(threadId, (prev) => {
      const f = prev.files[path];
      if (!f) return prev;
      return {
        ...prev,
        files: {
          ...prev.files,
          [path]: {
            ...f,
            version,
            base: content,
            dirty: f.text !== content,
            disk: undefined,
          },
        },
      };
    });
  },

  isOwnSave(threadId: string, path: string, version?: string): boolean {
    const rec = recentSaved.get(`${threadId}:${path}`);
    if (!rec) return false;
    if (Date.now() - rec.at > 4000) {
      recentSaved.delete(`${threadId}:${path}`);
      return false;
    }
    return !version || rec.version === version;
  },

  diskChanged(threadId: string, path: string, newVersion?: string) {
    update(threadId, (prev) => {
      const f = prev.files[path];
      if (!f) return prev;
      if (newVersion && newVersion === f.version) return prev;
      return {
        ...prev,
        files: {
          ...prev.files,
          [path]: { ...f, disk: { version: newVersion } },
        },
      };
    });
  },

  diskRemoved(threadId: string, path: string) {
    update(threadId, (prev) => {
      const f = prev.files[path];
      if (!f) return prev;
      return {
        ...prev,
        files: {
          ...prev.files,
          [path]: { ...f, disk: { removed: true } },
        },
      };
    });
  },

  keepMine(threadId: string, path: string, diskVersion: string) {
    update(threadId, (prev) => {
      const f = prev.files[path];
      if (!f) return prev;
      return {
        ...prev,
        files: {
          ...prev.files,
          [path]: { ...f, version: diskVersion, disk: undefined, dirty: true },
        },
      };
    });
  },

  setView(threadId: string, path: string, view: FileViewMode) {
    update(threadId, (prev) => {
      const f = prev.files[path];
      if (!f || f.view === view) return prev;
      return { ...prev, files: { ...prev.files, [path]: { ...f, view } } };
    });
  },

  renamed(threadId: string, from: string, to: string) {
    update(
      threadId,
      (prev) => {
        if (!prev.tabs.includes(from)) return prev;
        const tabs = prev.tabs.map((p) => (p === from ? to : p));
        const files = { ...prev.files };
        const f = files[from];
        delete files[from];
        files[to] = { ...f, path: to };
        return {
          tabs,
          active: prev.active === from ? to : prev.active,
          files,
        };
      },
      true,
    );
  },

  reset(threadId: string) {
    stores.delete(threadId);
    emit();
  },
};

export function useThreadBuffers(threadId: string): ThreadBuffersState {
  return useSyncExternalStore(
    fileBuffers.subscribe,
    () => fileBuffers.get(threadId),
    () => EMPTY,
  );
}

export function useHasDirtyFiles(threadId: string): boolean {
  return useSyncExternalStore(
    fileBuffers.subscribe,
    () => fileBuffers.hasDirty(threadId),
    () => false,
  );
}
