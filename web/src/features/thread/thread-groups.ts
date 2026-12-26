import type { Thread } from "../../api/types.gen.js";

export type RollupState =
  | "attention-waiting"
  | "attention-error"
  | "working"
  | "waiting-subagents"
  | "idle";

export type ThreadRollup = {
  thread: Thread;
  state: RollupState;
  hasActiveChildren: boolean;
};

type ChildFlags = {
  waiting: boolean;
  error: boolean;
  working: boolean;
  count: number;
};

function rootOf(t: Thread, lookup: ReadonlyMap<string, Thread>): Thread {
  let cur = t;
  const seen = new Set<string>([cur.id]);
  while (cur.parent_id) {
    const parent = lookup.get(cur.parent_id);
    if (!parent || seen.has(parent.id)) break;
    seen.add(parent.id);
    cur = parent;
  }
  return cur;
}

export function rollupPriority(state: RollupState): number {
  if (state === "attention-waiting") return 0;
  if (state === "attention-error") return 1;
  if (state === "working" || state === "waiting-subagents") return 2;
  return 3;
}

export function isAttentionState(state: RollupState): boolean {
  return state === "attention-waiting" || state === "attention-error";
}

export function isActiveState(state: RollupState): boolean {
  return state !== "idle";
}

export type ThreadSortOptions = {
  drafts?: ReadonlyMap<string, number>;
  currentThreadId?: string;
};

function threadRecency(t: Thread): string {
  return t.last_activity_at ?? t.created_at;
}

export function threadPriorityRank(item: ThreadRollup, options?: ThreadSortOptions): number {
  if (item.thread.pinned_at) return 0;
  if (item.thread.id !== options?.currentThreadId && options?.drafts?.has(item.thread.id)) return 1;
  if (item.state === "attention-waiting" || item.state === "attention-error") return 2;
  if (item.state === "working" || item.state === "waiting-subagents") return 3;
  if (item.thread.unread) return 4;
  return 5;
}

export function compareThreadRollups(a: ThreadRollup, b: ThreadRollup, options?: ThreadSortOptions): number {
  const ra = threadPriorityRank(a, options);
  const rb = threadPriorityRank(b, options);
  if (ra !== rb) return ra - rb;
  if (ra === 1 && options?.drafts) {
    const dt = (options.drafts.get(b.thread.id) ?? 0) - (options.drafts.get(a.thread.id) ?? 0);
    if (dt !== 0) return dt;
  }
  if (ra === 2) {
    const dp = rollupPriority(a.state) - rollupPriority(b.state);
    if (dp !== 0) return dp;
  }
  return threadRecency(b.thread).localeCompare(threadRecency(a.thread));
}

export function orderGroupRollups(
  items: ThreadRollup[],
  sessionOrder?: readonly string[],
  options?: ThreadSortOptions,
): ThreadRollup[] {
  const sorted = [...items].sort((a, b) => compareThreadRollups(a, b, options));
  if (!sessionOrder?.length) return sorted;
  const byId = new Map(sorted.map((item) => [item.thread.id, item]));
  const ordered: ThreadRollup[] = [];
  const seen = new Set<string>();
  for (const id of sessionOrder) {
    const item = byId.get(id);
    if (!item || seen.has(id)) continue;
    seen.add(id);
    ordered.push(item);
  }
  for (const item of sorted) {
    if (!seen.has(item.thread.id)) ordered.push(item);
  }
  return ordered;
}

// rollupThreads computes the effective state of each root thread by rolling up
// active subagent states (attention and working) into their root parent.
// Subagents themselves are not returned as sidebar rows.
export function rollupThreads(
  activeThreads: Thread[],
  lookup: ReadonlyMap<string, Thread>,
  needsAttention: (t: Thread) => boolean,
): Map<string, ThreadRollup> {
  const childrenByRoot = new Map<string, ChildFlags>();

  for (const t of activeThreads) {
    if (!t.parent_id) continue;
    const root = rootOf(t, lookup);
    if (root.id === t.id) continue;
    let flags = childrenByRoot.get(root.id);
    if (!flags) {
      flags = { waiting: false, error: false, working: false, count: 0 };
      childrenByRoot.set(root.id, flags);
    }
    flags.count += 1;
    if (needsAttention(t)) {
      if (t.status === "waiting" || (t.pending_questions ?? 0) > 0) flags.waiting = true;
      else if (t.status === "error") flags.error = true;
    }
    if (t.status === "working") flags.working = true;
  }

  const result = new Map<string, ThreadRollup>();
  for (const t of activeThreads) {
    if (t.parent_id) continue;
    const flags = childrenByRoot.get(t.id);
    let state: RollupState = "idle";
    if ((needsAttention(t) && (t.status === "waiting" || (t.pending_questions ?? 0) > 0)) || flags?.waiting) {
      state = "attention-waiting";
    } else if ((needsAttention(t) && t.status === "error") || flags?.error) {
      state = "attention-error";
    } else if (t.status === "working") {
      state = "working";
    } else if (flags?.working) {
      state = "waiting-subagents";
    }
    result.set(t.id, {
      thread: t,
      state,
      hasActiveChildren: (flags?.count ?? 0) > 0,
    });
  }

  return result;
}
