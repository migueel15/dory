import type { Thread } from "../../api/types.gen.js";
import { isCaptain } from "./captain.js";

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
  crewCounts?: { total: number; working: number; needsYou: number };
};

type ChildFlags = {
  waiting: boolean;
  error: boolean;
  working: boolean;
  count: number;
  crewTotal: number;
  crewWorking: number;
  crewNeedsYou: number;
};

function rootOf(t: Thread, lookup: ReadonlyMap<string, Thread>): Thread {
  let cur = t;
  const seen = new Set<string>([cur.id]);
  while (cur.parent_id || cur.captain_id) {
    const parentId = cur.parent_id ?? cur.captain_id;
    const parent = parentId ? lookup.get(parentId) : undefined;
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
    if (!t.parent_id && !t.captain_id) continue;
    const root = rootOf(t, lookup);
    if (root.id === t.id) continue;
    let flags = childrenByRoot.get(root.id);
    if (!flags) {
      flags = { waiting: false, error: false, working: false, count: 0, crewTotal: 0, crewWorking: 0, crewNeedsYou: 0 };
      childrenByRoot.set(root.id, flags);
    }
    flags.count += 1;
    const att = needsAttention(t);
    if (t.captain_id) {
      flags.crewTotal += 1;
      if (att) flags.crewNeedsYou += 1;
      else if (t.status === "working") flags.crewWorking += 1;
    }
    if (att) {
      if (t.status === "waiting" || (t.pending_questions ?? 0) > 0) flags.waiting = true;
      else if (t.status === "error") flags.error = true;
    }
    if (t.status === "working") flags.working = true;
  }

  const result = new Map<string, ThreadRollup>();
  for (const t of activeThreads) {
    if (t.parent_id || t.captain_id) continue;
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
    const rollup: ThreadRollup = {
      thread: t,
      state,
      hasActiveChildren: (flags?.count ?? 0) > 0,
    };
    if (flags && flags.crewTotal > 0) {
      rollup.crewCounts = {
        total: flags.crewTotal,
        working: flags.crewWorking,
        needsYou: flags.crewNeedsYou,
      };
    }
    result.set(t.id, rollup);
  }

  return result;
}

// Captains have their own section above the list: they are taken out of the
// groups and of the loose threads, keeping the order they come in.
export function splitCaptains(items: readonly ThreadRollup[]): { captains: ThreadRollup[]; rest: ThreadRollup[] } {
  const captains: ThreadRollup[] = [];
  const rest: ThreadRollup[] = [];
  for (const item of items) (isCaptain(item.thread) ? captains : rest).push(item);
  return { captains, rest };
}

// foldedCaptain is the card a folded section keeps on top of the stack: the
// selected captain, or the first one.
export function foldedCaptain(captains: readonly ThreadRollup[], selectedID?: string): string | undefined {
  return (captains.find((item) => item.thread.id === selectedID) ?? captains[0])?.thread.id;
}
