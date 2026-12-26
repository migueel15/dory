import type { QueryClient } from "@tanstack/react-query";
import type { Thread, ThreadView } from "./types.gen";
import { qk } from "./queries/keys";

// Fields in ThreadView that the thread summary is allowed to update while an
// open stream owns `status` and `running`.
const VIEW_MERGE_KEYS = [
  "unread",
  "read_at",
  "last_activity_at",
  "updated_at",
  "title",
  "pinned_at",
  "snoozed_until",
  "settled_at",
] as const;

// Shared fields between Thread and ThreadView that trigger a full refetch when
// they differ (e.g. pending_settings or blocked_reason are not in the summary).
const VIEW_REFETCH_KEYS = [
  "node_id",
  "project_id",
  "task_id",
  "task_linked_at",
  "parent_id",
  "origin_id",
  "side_of",
  "provider",
  "model",
  "effort",
  "runtime_mode",
  "mode",
  "kind",
  "branch",
  "state_stale",
  "cycle_started_at",
  "created_at",
  "archived_at",
] as const;

// Structural fields that determine which ["threads", ...] list a thread belongs to.
const LIST_RELOAD_KEYS = [
  "archived_at",
  "parent_id",
  "origin_id",
  "side_of",
  "task_id",
  "project_id",
] as const;

function sameThread(a: Thread, b: Thread): boolean {
  const ka = Object.keys(a) as (keyof Thread)[];
  const kb = Object.keys(b) as (keyof Thread)[];
  if (ka.length !== kb.length) return false;
  for (const k of ka) {
    if (a[k] !== b[k]) return false;
  }
  return true;
}

// patchThreadInList replaces the matching thread summary in a cached list,
// returning the same array reference when the thread is absent or unchanged.
export function patchThreadInList(list: Thread[] | undefined, next: Thread): Thread[] | undefined {
  if (!list) return list;
  const idx = list.findIndex((t) => t.id === next.id);
  if (idx === -1) return list;
  if (sameThread(list[idx], next)) return list;
  const copy = list.slice();
  copy[idx] = next;
  return copy;
}

// listNeedsReload reports whether changing prev -> next can move the thread
// between cached ["threads", ...] lists (archived, parent, origin, task, project).
export function listNeedsReload(prev: Thread | undefined, next: Thread): boolean {
  if (!prev) return !next.archived_at;
  for (const k of LIST_RELOAD_KEYS) {
    if (prev[k] !== next[k]) return true;
  }
  return false;
}

// mergeSummaryIntoView merges safe metadata fields from a summary into an open
// thread's cached view without touching status or running (owned by the stream).
export function mergeSummaryIntoView(
  view: ThreadView,
  summary: Thread,
): { view: ThreadView; refetch: boolean } {
  // A block or a pending change of settings ends without the summary saying so.
  if (summary.status === "error" || summary.status === "waiting" || (summary.pending_questions ?? 0) !== (view.pending_questions ?? 0) || view.blocked_reason || view.pending_settings) {
    return { view, refetch: true };
  }
  for (const k of VIEW_REFETCH_KEYS) {
    if (view[k] !== summary[k]) {
      return { view, refetch: true };
    }
  }
  let changed = false;
  const patch: Partial<ThreadView> = {};
  for (const k of VIEW_MERGE_KEYS) {
    if (view[k] !== summary[k]) {
      (patch as Record<string, unknown>)[k] = summary[k];
      changed = true;
    }
  }
  if (!changed) return { view, refetch: false };
  return { view: { ...view, ...patch }, refetch: false };
}

export type ThreadStateBatcherOptions = {
  qc: QueryClient;
  fetchSummary: (id: string) => Promise<Thread[]>;
  hasOpenStream: (id: string) => boolean;
  batchMs?: number;
  boardThrottleMs?: number;
  maxBatchIds?: number;
};

export type ThreadStateBatcher = {
  add: (id: string, immediate?: boolean) => void;
  dispose: () => void;
};

// createThreadStateBatcher coalesces "thread" and "thread_state" events,
// fetches only the affected summaries, patches cached lists in place, and
// throttles board/card invalidations with a trailing refresh.
export function createThreadStateBatcher(opts: ThreadStateBatcherOptions): ThreadStateBatcher {
  const {
    qc,
    fetchSummary,
    hasOpenStream,
    batchMs = 250,
    boardThrottleMs = 2000,
    maxBatchIds = 10,
  } = opts;

  let disposed = false;
  const pendingIds = new Set<string>();
  const inFlight = new Set<string>();
  const dirty = new Set<string>();
  const version = new Map<string, number>();

  let batchTimer: ReturnType<typeof setTimeout> | undefined;
  let boardTimer: ReturnType<typeof setTimeout> | undefined;
  let lastBoardAt = -Infinity;

  const invalidateBoard = () => {
    qc.invalidateQueries({ queryKey: qk.board() });
    qc.invalidateQueries({ queryKey: qk.card() });
  };

  const scheduleBoardRefresh = () => {
    if (boardTimer !== undefined) return;
    const now = Date.now();
    const wait = boardThrottleMs - (now - lastBoardAt);
    if (wait <= 0) {
      lastBoardAt = now;
      invalidateBoard();
    } else {
      boardTimer = setTimeout(() => {
        boardTimer = undefined;
        if (disposed) return;
        lastBoardAt = Date.now();
        invalidateBoard();
      }, wait);
    }
  };

  const applySummary = (id: string, rows: Thread[]) => {
    const next = rows.find((r) => r.id === id) ?? rows[0];
    if (!next) {
      qc.invalidateQueries({ queryKey: qk.threads() });
      qc.invalidateQueries({ queryKey: qk.thread(id) });
      return;
    }

    const queries = qc.getQueryCache().findAll({ queryKey: qk.threads() });
    const activeQuery = qc.getQueryCache().find({ queryKey: qk.threads("all") });
    let needReload = false;

    if (activeQuery && Array.isArray(activeQuery.state.data)) {
      const inActive = (activeQuery.state.data as Thread[]).some((t) => t.id === id);
      if (!inActive && !next.archived_at) {
        needReload = true;
      }
    }

    const fetchingKeys: unknown[][] = [];
    for (const query of queries) {
      if (query.state.fetchStatus === "fetching") {
        fetchingKeys.push(query.queryKey as unknown[]);
      }
      const list = query.state.data as Thread[] | undefined;
      if (!Array.isArray(list)) continue;
      const prev = list.find((t) => t.id === id);
      if (!prev) continue;
      if (listNeedsReload(prev, next)) {
        needReload = true;
      }
      const patched = patchThreadInList(list, next);
      if (patched !== list) {
        qc.setQueryData(query.queryKey, patched);
      }
    }

    if (needReload) {
      qc.invalidateQueries({ queryKey: qk.threads() });
    } else {
      for (const key of fetchingKeys) {
        qc.invalidateQueries({ queryKey: key });
      }
    }

    if (hasOpenStream(id)) {
      const view = qc.getQueryData<ThreadView>(qk.thread(id));
      if (view) {
        const { view: merged, refetch } = mergeSummaryIntoView(view, next);
        if (refetch) {
          qc.invalidateQueries({ queryKey: qk.thread(id) });
        } else if (merged !== view) {
          qc.setQueryData(qk.thread(id), merged);
        }
      }
    } else {
      qc.invalidateQueries({ queryKey: qk.thread(id) });
    }
  };

  const fetchAndApply = (id: string) => {
    const token = version.get(id) ?? 0;
    inFlight.add(id);
    fetchSummary(id)
      .then((rows) => {
        if (disposed) return;
        inFlight.delete(id);
        if (dirty.has(id) || (version.get(id) ?? 0) !== token) {
          dirty.delete(id);
          fetchAndApply(id);
          return;
        }
        applySummary(id, rows);
      })
      .catch(() => {
        if (disposed) return;
        inFlight.delete(id);
        if (dirty.has(id) || (version.get(id) ?? 0) !== token) {
          dirty.delete(id);
          fetchAndApply(id);
          return;
        }
        qc.invalidateQueries({ queryKey: qk.threads() });
        qc.invalidateQueries({ queryKey: qk.thread(id) });
      });
  };

  const flush = () => {
    batchTimer = undefined;
    if (disposed) return;
    const ids = Array.from(pendingIds);
    pendingIds.clear();
    if (ids.length === 0) return;

    if (ids.length > maxBatchIds) {
      qc.invalidateQueries({ queryKey: qk.threads() });
      for (const id of ids) {
        qc.invalidateQueries({ queryKey: qk.thread(id) });
      }
      return;
    }

    for (const id of ids) {
      if (inFlight.has(id)) {
        dirty.add(id);
      } else {
        fetchAndApply(id);
      }
    }
  };

  return {
    add(id: string, immediate = false) {
      if (disposed) return;
      version.set(id, (version.get(id) ?? 0) + 1);
      if (inFlight.has(id)) {
        dirty.add(id);
      } else {
        pendingIds.add(id);
        // Persisted edits such as renames should not wait behind runtime updates.
        // A stream of state changes must not postpone an already scheduled flush.
        if (immediate || batchTimer === undefined) {
          clearTimeout(batchTimer);
          batchTimer = setTimeout(flush, immediate ? 0 : batchMs);
        }
      }
      scheduleBoardRefresh();
    },
    dispose() {
      disposed = true;
      clearTimeout(batchTimer);
      clearTimeout(boardTimer);
      batchTimer = undefined;
      boardTimer = undefined;
    },
  };
}
