import { useSyncExternalStore } from "react";
import { storage, storageKeys } from "../storage.js";

export type FileViewMode = "editor" | "diff";

export type OpenFile = {
  path: string;
  version: string;
  // Content as loaded / last saved: merge ancestor, NOT the dirty baseline.
  base: string;
  // Last known on-disk content (updated on load, save and external-change
  // probes). dirty is always text !== diskText, so undoing back to base
  // after the disk moved does NOT look clean, and a clean buffer whose file
  // changes on disk can be reloaded safely.
  diskText: string;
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
  cursor?: { line: number; col: number; seq: number };
};

export type ThreadBuffersState = {
  tabs: string[];
  active: string | null;
  split: string | null;
  files: Record<string, OpenFile>;
};

const EMPTY: ThreadBuffersState = { tabs: [], active: null, split: null, files: {} };

const stores = new Map<string, ThreadBuffersState>();
const listeners = new Set<() => void>();
const recentSaved = new Map<string, { version: string; at: number }>();

function filesStorageKey(key: string) {
  if (key.startsWith("thread:")) return storageKeys.threadFiles(key.slice("thread:".length));
  if (key.startsWith("project:")) return storageKeys.projectFiles(key.slice("project:".length));
  return storageKeys.threadFiles(key);
}

export function filesExpandedStorageKey(key: string) {
  if (key.startsWith("thread:")) {
    return storageKeys.threadFilesExpanded(key.slice("thread:".length));
  }
  if (key.startsWith("project:")) {
    return storageKeys.projectFilesExpanded(key.slice("project:".length));
  }
  return storageKeys.threadFilesExpanded(key);
}

function emit() {
  for (const fn of listeners) fn();
}

function persist(key: string, state: ThreadBuffersState) {
  storage.setJSON(filesStorageKey(key), {
    tabs: state.tabs,
    active: state.active,
    split: state.split,
  });
}

function getState(key: string): ThreadBuffersState {
  let s = stores.get(key);
  if (!s) {
    const saved = storage.getJSON<{ tabs?: string[]; active?: string | null; split?: string | null }>(
      filesStorageKey(key),
      {},
    );
    const tabs = Array.isArray(saved.tabs) ? saved.tabs.filter((x) => typeof x === "string") : [];
    const active = typeof saved.active === "string" && tabs.includes(saved.active)
      ? saved.active
      : tabs[0] ?? null;
    const split = typeof saved.split === "string" && tabs.includes(saved.split)
      ? saved.split
      : null;
    const files: Record<string, OpenFile> = {};
    for (const p of tabs) {
      files[p] = {
        path: p,
        version: "",
        base: "",
        diskText: "",
        text: "",
        dirty: false,
        loading: true,
        view: "editor",
      };
    }
    s = { tabs, active, split, files };
    stores.set(key, s);
  }
  return s;
}

function update(key: string, fn: (prev: ThreadBuffersState) => ThreadBuffersState, saveTabs = false) {
  const prev = getState(key);
  const next = fn(prev);
  if (next === prev) return;
  stores.set(key, next);
  if (saveTabs) persist(key, next);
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

  hasDirty(key: string): boolean {
    const s = stores.get(key);
    if (!s) return false;
    return s.tabs.some((p) => s.files[p]?.dirty);
  },

  hasAnyDirty(): boolean {
    for (const s of stores.values()) {
      if (s.tabs.some((p) => s.files[p]?.dirty)) return true;
    }
    return false;
  },

  open(key: string, path: string, opts?: { preview?: boolean; view?: FileViewMode; line?: number; col?: number }) {
    update(
      key,
      (prev) => {
        const existing = prev.files[path];
        if (existing) {
          const nextFile: OpenFile = {
            ...existing,
            preview: opts?.preview === false ? false : existing.preview,
            view: opts?.view ?? existing.view,
            cursor: opts?.line
              ? { line: opts.line, col: opts.col ?? 1, seq: (existing.cursor?.seq ?? 0) + 1 }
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
        let replacedPreviewPath: string | undefined;
        if (opts?.preview) {
          const previewPath = tabs.find((p) => files[p]?.preview && !files[p]?.dirty);
          if (previewPath) {
            replacedPreviewPath = previewPath;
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
          diskText: "",
          text: "",
          dirty: false,
          preview: opts?.preview ?? false,
          loading: true,
          view: opts?.view ?? "editor",
          cursor: opts?.line ? { line: opts.line, col: opts.col ?? 1, seq: 1 } : undefined,
        };
        return {
          ...prev,
          tabs,
          active: path,
          split: prev.split === replacedPreviewPath ? null : prev.split,
          files,
        };
      },
      true,
    );
  },

  pin(key: string, path: string) {
    update(key, (prev) => {
      const f = prev.files[path];
      if (!f || !f.preview) return prev;
      return { ...prev, files: { ...prev.files, [path]: { ...f, preview: false } } };
    });
  },

  setActive(key: string, path: string) {
    update(
      key,
      (prev) => (prev.tabs.includes(path) ? { ...prev, active: path } : prev),
      true,
    );
  },

  reorder(key: string, path: string, toIndex: number) {
    update(
      key,
      (prev) => {
        const fromIndex = prev.tabs.indexOf(path);
        if (fromIndex === -1 || Number.isNaN(toIndex)) return prev;
        const tabs = [...prev.tabs];
        tabs.splice(fromIndex, 1);
        const targetIndex = Math.max(0, Math.min(Math.trunc(toIndex), tabs.length));
        if (targetIndex === fromIndex) return prev;
        tabs.splice(targetIndex, 0, path);
        return { ...prev, tabs };
      },
      true,
    );
  },

  setSplit(key: string, path: string | null) {
    update(
      key,
      (prev) => {
        if (path !== null && !prev.tabs.includes(path)) return prev;
        if (prev.split === path) return prev;
        return { ...prev, split: path };
      },
      true,
    );
  },

  close(key: string, path: string) {
    update(
      key,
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
        return {
          tabs,
          active,
          split: prev.split === path ? null : prev.split,
          files,
        };
      },
      true,
    );
  },

  loaded(
    key: string,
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
    update(key, (prev) => {
      const f = prev.files[path];
      if (!f) return prev;
      if (f.dirty && !force) {
        if (data.version !== f.version) {
          return {
            ...prev,
            files: {
              ...prev.files,
              [path]: {
                ...f,
                version: data.version,
                diskText: data.content,
                dirty: f.text !== data.content,
                disk: { version: data.version },
              },
            },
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
            diskText: data.content,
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

  loadError(key: string, path: string, message: string) {
    update(key, (prev) => {
      const f = prev.files[path];
      if (!f) return prev;
      return {
        ...prev,
        files: { ...prev.files, [path]: { ...f, loading: false, error: message } },
      };
    });
  },

  edit(key: string, path: string, text: string) {
    update(key, (prev) => {
      const f = prev.files[path];
      if (!f) return prev;
      const dirty = text !== f.diskText;
      return {
        ...prev,
        files: {
          ...prev.files,
          [path]: { ...f, text, dirty, preview: false },
        },
      };
    });
  },

  saved(key: string, path: string, content: string, version: string) {
    recentSaved.set(`${key}:${path}`, { version, at: Date.now() });
    update(key, (prev) => {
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
            diskText: content,
            dirty: f.text !== content,
            disk: undefined,
          },
        },
      };
    });
  },

  isOwnSave(key: string, path: string, version?: string): boolean {
    const rec = recentSaved.get(`${key}:${path}`);
    if (!rec) return false;
    if (Date.now() - rec.at > 4000) {
      recentSaved.delete(`${key}:${path}`);
      return false;
    }
    return !version || rec.version === version;
  },

  diskChanged(key: string, path: string, newVersion?: string) {
    update(key, (prev) => {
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

  // Records freshly read on-disk content without touching the buffer text:
  // dirty is recomputed against the disk, and the conflict flag is set only
  // when the disk content diverged from what was loaded/last saved (base).
  diskProbed(key: string, path: string, data: { content: string; version: string }) {
    update(key, (prev) => {
      const f = prev.files[path];
      if (!f) return prev;
      const diverged = data.content !== f.base;
      return {
        ...prev,
        files: {
          ...prev.files,
          [path]: {
            ...f,
            diskText: data.content,
            version: data.version,
            dirty: f.text !== data.content,
            disk: diverged ? { version: data.version } : f.disk?.removed ? f.disk : undefined,
          },
        },
      };
    });
  },

  diskRemoved(key: string, path: string) {
    update(key, (prev) => {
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

  keepMine(key: string, path: string, diskVersion: string) {
    update(key, (prev) => {
      const f = prev.files[path];
      if (!f) return prev;
      // The disk content becomes the new base, so the next save overwrites
      // it with the buffer instead of conflicting again.
      return {
        ...prev,
        files: {
          ...prev.files,
          [path]: { ...f, version: diskVersion, base: f.diskText, disk: undefined, dirty: f.text !== f.diskText },
        },
      };
    });
  },

  setView(key: string, path: string, view: FileViewMode) {
    update(key, (prev) => {
      const f = prev.files[path];
      if (!f || f.view === view) return prev;
      return { ...prev, files: { ...prev.files, [path]: { ...f, view } } };
    });
  },

  renamed(key: string, from: string, to: string) {
    update(
      key,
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
          split: prev.split === from ? to : prev.split,
          files,
        };
      },
      true,
    );
  },

  reset(key: string) {
    stores.delete(key);
    emit();
  },
};

export function useThreadBuffers(key: string): ThreadBuffersState {
  return useSyncExternalStore(
    fileBuffers.subscribe,
    () => fileBuffers.get(key),
    () => EMPTY,
  );
}

export function useHasDirtyFiles(key: string): boolean {
  return useSyncExternalStore(
    fileBuffers.subscribe,
    () => fileBuffers.hasDirty(key),
    () => false,
  );
}
