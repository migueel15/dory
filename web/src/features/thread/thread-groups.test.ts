// @ts-nocheck -- runs with node:test; the project has no @types/node
import { test } from "node:test";
import assert from "node:assert/strict";
import { compareThreadRollups, orderGroupRollups, rollupPriority, rollupThreads, splitCaptains } from "./thread-groups.js";

const needsAttention = (t) => !t.archived_at && !t.settled_at && (t.status === "waiting" || t.status === "error" || (t.pending_questions ?? 0) > 0);

test("subagents are excluded from root rows and roll up working state as waiting-subagents", () => {
  const parent = { id: "p", status: "idle" };
  const child = { id: "c1", parent_id: "p", status: "working" };
  const lookup = new Map([[parent.id, parent], [child.id, child]]);
  const rollups = rollupThreads([parent, child], lookup, needsAttention);

  assert.equal(rollups.size, 1);
  assert.deepEqual(rollups.get("p"), {
    thread: parent,
    state: "waiting-subagents",
    hasActiveChildren: true,
  });
});

test("working parent stays working even when subagents are also working", () => {
  const parent = { id: "p", status: "working" };
  const child = { id: "c1", parent_id: "p", status: "working" };
  const lookup = new Map([[parent.id, parent], [child.id, child]]);
  const rollups = rollupThreads([parent, child], lookup, needsAttention);

  assert.equal(rollups.get("p")?.state, "working");
});

test("subagent needing attention rolls up to parent and sorts before working", () => {
  const parent = { id: "p", status: "working" };
  const child = { id: "c1", parent_id: "p", status: "waiting" };
  const grandChild = { id: "c2", parent_id: "c1", status: "error" };
  const lookup = new Map([[parent.id, parent], [child.id, child], [grandChild.id, grandChild]]);
  const rollups = rollupThreads([parent, child, grandChild], lookup, needsAttention);

  assert.equal(rollups.get("p")?.state, "attention-waiting");
  assert.ok(rollupPriority("attention-waiting") < rollupPriority("attention-error"));
  assert.ok(rollupPriority("attention-error") < rollupPriority("working"));
  assert.equal(rollupPriority("working"), rollupPriority("waiting-subagents"));
});

test("idle parent with only idle subagents stays idle", () => {
  const parent = { id: "p", status: "idle" };
  const child = { id: "c1", parent_id: "p", status: "idle" };
  const lookup = new Map([[parent.id, parent], [child.id, child]]);
  const rollups = rollupThreads([parent, child], lookup, needsAttention);

  assert.equal(rollups.get("p")?.state, "idle");
  assert.equal(rollups.get("p")?.hasActiveChildren, true);
});

test("working or idle thread with pending_questions rolls up as attention-waiting", () => {
  const working = { id: "w", status: "working", pending_questions: 1 };
  const idle = { id: "i", status: "idle", pending_questions: 2 };
  const lookup = new Map([[working.id, working], [idle.id, idle]]);
  const rollups = rollupThreads([working, idle], lookup, needsAttention);

  assert.equal(rollups.get("w")?.state, "attention-waiting");
  assert.equal(rollups.get("i")?.state, "attention-waiting");
});

test("compareThreadRollups orders pinned, drafts, attention, working, unread, then read, tie-breaking by recency", () => {
  const mk = (id, state, extra = {}) => ({
    thread: { id, created_at: "2026-01-01T00:00:00Z", last_activity_at: "2026-01-01T00:00:00Z", unread: false, ...extra },
    state,
    hasActiveChildren: false,
  });

  const items = [
    mk("read-old", "idle", { last_activity_at: "2026-01-01T01:00:00Z" }),
    mk("read-new", "idle", { last_activity_at: "2026-01-01T02:00:00Z" }),
    mk("unread-old", "idle", { unread: true, last_activity_at: "2026-01-01T01:00:00Z" }),
    mk("unread-new", "idle", { unread: true, last_activity_at: "2026-01-01T03:00:00Z" }),
    mk("working", "working", { last_activity_at: "2026-01-01T01:00:00Z" }),
    mk("error", "attention-error", { last_activity_at: "2026-01-01T01:00:00Z" }),
    mk("waiting", "attention-waiting", { last_activity_at: "2026-01-01T01:00:00Z" }),
    mk("draft", "idle", { last_activity_at: "2026-01-01T01:00:00Z" }),
    mk("pinned-old", "idle", { pinned_at: "2026-01-01T00:00:00Z", last_activity_at: "2026-01-01T01:00:00Z" }),
    mk("pinned-new", "idle", { pinned_at: "2026-01-01T00:00:00Z", last_activity_at: "2026-01-01T04:00:00Z" }),
  ];

  const drafts = new Map([["draft", 100]]);
  const sorted = [...items].sort((a, b) => compareThreadRollups(a, b, { drafts }));

  assert.deepEqual(sorted.map((x) => x.thread.id), [
    "pinned-new",
    "pinned-old",
    "draft",
    "waiting",
    "error",
    "working",
    "unread-new",
    "unread-old",
    "read-new",
    "read-old",
  ]);
});

test("orderGroupRollups uses priority and recency by default and respects temporary sessionOrder", () => {
  const mk = (id, state, extra = {}) => ({
    thread: { id, created_at: "2026-01-01T00:00:00Z", last_activity_at: "2026-01-01T00:00:00Z", unread: false, ...extra },
    state,
    hasActiveChildren: false,
  });

  const items = [
    mk("read", "idle", { last_activity_at: "2026-01-01T05:00:00Z" }),
    mk("unread", "idle", { unread: true, last_activity_at: "2026-01-01T02:00:00Z" }),
    mk("working", "working", { last_activity_at: "2026-01-01T01:00:00Z" }),
    mk("pinned", "idle", { pinned_at: "2026-01-01T00:00:00Z", last_activity_at: "2026-01-01T00:30:00Z" }),
  ];

  assert.deepEqual(
    orderGroupRollups(items).map((x) => x.thread.id),
    ["pinned", "working", "unread", "read"],
  );

  assert.deepEqual(
    orderGroupRollups(items, ["read", "pinned", "unread"]).map((x) => x.thread.id),
    ["read", "pinned", "unread", "working"],
  );
});

test("crew threads with captain_id are hidden from root and roll up into captain with crewCounts", () => {
  const captain = { id: "cap", status: "idle", captain_promoted_at: "2026-01-01T00:00:00Z" };
  const c1 = { id: "c1", captain_id: "cap", status: "working" };
  const c2 = { id: "c2", captain_id: "cap", status: "waiting" };
  const c3 = { id: "c3", captain_id: "cap", status: "idle" };
  const lookup = new Map([
    [captain.id, captain],
    [c1.id, c1],
    [c2.id, c2],
    [c3.id, c3],
  ]);
  const rollups = rollupThreads([captain, c1, c2, c3], lookup, needsAttention);

  assert.equal(rollups.size, 1);
  assert.equal(rollups.get("cap")?.state, "attention-waiting");
  assert.equal(rollups.get("cap")?.hasActiveChildren, true);
  assert.deepEqual(rollups.get("cap")?.crewCounts, {
    total: 3,
    working: 1,
    needsYou: 1,
  });
});

const rollup = (id, extra = {}) => ({ thread: { id, status: "idle", created_at: "2026-01-01T00:00:00Z", ...extra }, state: "idle", hasActiveChildren: false });
const promoted = { captain_promoted_at: "2026-01-02T00:00:00Z" };

test("captains leave the list, pinned or not, keeping their order", () => {
  const items = [rollup("pinned", { pinned_at: "2026-01-03T00:00:00Z" }), rollup("c1", promoted), rollup("loose"), rollup("c2", { ...promoted, pinned_at: "2026-01-03T00:00:00Z" })];
  const { captains, rest } = splitCaptains(items);

  assert.deepEqual(captains.map((i) => i.thread.id), ["c1", "c2"]);
  assert.deepEqual(rest.map((i) => i.thread.id), ["pinned", "loose"]);
});

test("pinned captains go first once the list is sorted", () => {
  const items = [rollup("recent", { ...promoted, last_activity_at: "2026-02-01T00:00:00Z" }), rollup("pinned", { ...promoted, pinned_at: "2026-01-03T00:00:00Z" })];
  items.sort((a, b) => compareThreadRollups(a, b));

  assert.deepEqual(splitCaptains(items).captains.map((i) => i.thread.id), ["pinned", "recent"]);
});

test("a pinned captain goes before an unpinned one that needs attention", () => {
  const items = [{ ...rollup("urgent", promoted), state: "attention-waiting" }, rollup("pinned", { ...promoted, pinned_at: "2026-01-03T00:00:00Z" })];
  items.sort((a, b) => compareThreadRollups(a, b));

  assert.deepEqual(splitCaptains(items).captains.map((i) => i.thread.id), ["pinned", "urgent"]);
});
