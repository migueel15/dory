import test from "node:test";
import assert from "node:assert/strict";
import {
  applyPairCodeEdit,
  formatPairCode,
  isDevThread,
  groupThreadsByNode,
  buildWorktreeQuery,
  findWorktreeForThread,
  buildListItems,
  filterItems,
  hasStartingItem,
} from "./public/model.js";

test("isDevThread excludes archived, chat, and child threads", () => {
  assert.equal(isDevThread({ id: "1", mode: "code", kind: "feature" }), true);
  assert.equal(isDevThread({ id: "2", archived_at: "2026-12-29T01:00:00Z" }), false);
  assert.equal(isDevThread({ id: "3", mode: "chat" }), false);
  assert.equal(isDevThread({ id: "4", kind: "chat" }), false);
  assert.equal(isDevThread({ id: "5", parent_id: "parent-1" }), false);
});

test("findWorktreeForThread prefers thread.id === worktree.name then branch", () => {
  const worktrees = [
    { id: "wt-1", name: "thr-a", branch: "feat/shared" },
    { id: "wt-2", name: "other", branch: "feat/branch-only" },
  ];

  assert.equal(
    findWorktreeForThread({ id: "thr-a", branch: "feat/branch-only" }, worktrees)?.id,
    "wt-1"
  );
  assert.equal(
    findWorktreeForThread({ id: "thr-b", branch: "feat/branch-only" }, worktrees)?.id,
    "wt-2"
  );
  assert.equal(findWorktreeForThread({ id: "thr-c", branch: "feat/none" }, worktrees), null);
});

test("buildWorktreeQuery deduplicates names and branches", () => {
  const qs = buildWorktreeQuery([
    { id: "t1", branch: "feat/a" },
    { id: "t1", branch: "feat/a" },
    { id: "t2", branch: "feat/a" },
    { id: "t3", branch: "feat/b" },
  ]);
  const params = new URLSearchParams(qs);
  assert.deepEqual(params.getAll("name"), ["t1", "t2", "t3"]);
  assert.deepEqual(params.getAll("branch"), ["feat/a", "feat/b"]);
});

test("buildListItems groups threads sharing a worktree and sorts ready, starting, then activity", () => {
  const mesh = {
    node_id: "node-pc",
    peers: [{ id: "node-lab", name: "Lab", connected: false }],
  };
  const threads = [
    { id: "t-old", node_id: "node-pc", title: "Antiguo", branch: "feat/old", last_activity_at: "2026-12-29T01:00:00Z" },
    { id: "t-new", node_id: "node-pc", title: "Nuevo", branch: "feat/new", last_activity_at: "2026-12-29T03:00:00Z" },
    { id: "t-start", node_id: "node-pc", title: "Arrancando", branch: "feat/start", last_activity_at: "2026-12-29T00:00:00Z" },
    { id: "t-ready-1", node_id: "node-pc", title: "Listo 1", branch: "feat/ready", last_activity_at: "2026-12-29T01:00:00Z" },
    { id: "t-ready-2", node_id: "node-pc", title: "Listo 2", branch: "feat/ready", last_activity_at: "2026-12-29T02:00:00Z" },
    { id: "t-off", node_id: "node-lab", title: "Remoto", branch: "feat/lab", last_activity_at: "2026-12-29T04:00:00Z" },
  ];
  const worktreesByNode = {
    "node-pc": [
      { id: "wt-ready", name: "t-ready-1", branch: "feat/ready", status: "ready" },
      { id: "wt-start", name: "t-start", branch: "feat/start", status: "starting" },
      { id: "wt-old", name: "t-old", branch: "feat/old", status: "stopped" },
      { id: "wt-new", name: "t-new", branch: "feat/new", status: "stopped" },
    ],
  };

  const items = buildListItems({ threads, mesh, worktreesByNode });
  assert.equal(items.length, 5);
  assert.equal(items[0].state, "ready");
  assert.equal(items[0].threads.length, 2);
  assert.equal(items[0].title, "Listo 2");
  assert.equal(items[1].state, "starting");
  assert.equal(items[2].state, "offline");
  assert.equal(items[3].title, "Nuevo");
  assert.equal(items[4].title, "Antiguo");
  assert.equal(hasStartingItem(items), true);

  // Threads without a worktree are hidden once their hub answered.
  const extra = { id: "t-none", node_id: "node-pc", title: "Sin worktree", branch: "main" };
  assert.equal(buildListItems({ threads: [...threads, extra], mesh, worktreesByNode }).length, 5);
});

test("buildListItems marks tools_missing as missing_service and outdated worktrees", () => {
  const mesh = { node_id: "node-a", peers: [{ id: "node-b", name: "B", connected: true }] };
  const threads = [
    { id: "t1", node_id: "node-a", title: "Outdated", branch: "feat/old" },
    { id: "t2", node_id: "node-b", title: "No hub", branch: "feat/nohub" },
  ];
  const items = buildListItems({
    threads,
    mesh,
    worktreesByNode: {
      "node-a": [{ id: "wt-1", name: "t1", branch: "feat/old", status: "stopped", outdated: true }],
    },
    nodeErrors: {
      "node-b": "tools_missing",
    },
  });

  const outdated = items.find((i) => i.primaryThread.id === "t1");
  const missing = items.find((i) => i.primaryThread.id === "t2");
  assert.equal(outdated.state, "outdated");
  assert.equal(outdated.stateLabel, "Actualiza la rama");
  assert.equal(missing.state, "missing_service");
  assert.equal(missing.stateLabel, "Falta el servicio");
});

test("groupThreadsByNode skips non-dev threads and filterItems matches text", () => {
  const mesh = { node_id: "node-pc", peers: [] };
  const groups = groupThreadsByNode(
    [
      { id: "t1", node_id: "node-pc", title: "Valido" },
      { id: "t2", node_id: "node-pc", title: "Chat", mode: "chat" },
    ],
    mesh
  );
  assert.equal(groups.length, 1);
  assert.equal(groups[0].threads.length, 1);

  const items = buildListItems({
    threads: [{ id: "t1", node_id: "node-pc", title: "Atajos", branch: "feat/keys" }],
    mesh,
  });
  assert.equal(filterItems(items, "keys").length, 1);
  assert.equal(filterItems(items, "parado").length, 1);
  assert.equal(filterItems(items, "nada").length, 0);
});

test("formatPairCode adds the hyphen after the fourth digit and formats pasted codes", () => {
  assert.equal(formatPairCode("123"), "123");
  assert.equal(formatPairCode("1234"), "1234-");
  assert.equal(formatPairCode("12345"), "1234-5");
  assert.equal(formatPairCode("12345678"), "1234-5678");
  assert.equal(formatPairCode("1234 5678"), "1234-5678");
  assert.equal(formatPairCode("ab123456789"), "1234-5678");
});

test("applyPairCodeEdit keeps the caret after the automatic hyphen", () => {
  assert.deepEqual(applyPairCodeEdit("", "1234", 4), { value: "1234-", caret: 5 });
  assert.deepEqual(applyPairCodeEdit("1234-", "12345", 5), { value: "1234-5", caret: 6 });
  assert.deepEqual(applyPairCodeEdit("", "12345678", 8), { value: "1234-5678", caret: 9 });
});

test("applyPairCodeEdit deletes the fourth digit only on collapsed Backspace behind the hyphen", () => {
  const backspace = { inputType: "deleteContentBackward" };
  assert.deepEqual(applyPairCodeEdit("1234-", "1234", 4, { ...backspace, selectionStart: 5, selectionEnd: 5 }), { value: "123", caret: 3 });
  assert.deepEqual(applyPairCodeEdit("1234-5678", "12345678", 4, { ...backspace, selectionStart: 5, selectionEnd: 5 }), { value: "1235-678", caret: 3 });
});

test("applyPairCodeEdit keeps valid digits when pasting, deleting a selection or pressing Delete", () => {
  assert.deepEqual(
    applyPairCodeEdit("1234-5678", "12345678", 8, { inputType: "insertFromPaste", selectionStart: 0, selectionEnd: 9 }),
    { value: "1234-5678", caret: 9 },
  );
  assert.deepEqual(
    applyPairCodeEdit("1234-5678", "1234 5678", 9, { inputType: "insertFromPaste", selectionStart: 0, selectionEnd: 9 }),
    { value: "1234-5678", caret: 9 },
  );
  assert.deepEqual(
    applyPairCodeEdit("1234-5678", "12345678", 4, { inputType: "deleteContentBackward", selectionStart: 4, selectionEnd: 5 }),
    { value: "1234-5678", caret: 5 },
  );
  assert.deepEqual(
    applyPairCodeEdit("1234-5678", "12345678", 4, { inputType: "deleteContentForward", selectionStart: 4, selectionEnd: 4 }),
    { value: "1234-5678", caret: 5 },
  );
});
