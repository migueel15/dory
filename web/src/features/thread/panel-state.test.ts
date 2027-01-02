// @ts-nocheck -- runs with node:test; the project has no @types/node
import { test } from "node:test";
import assert from "node:assert/strict";
import { front, fullArtifact, settle, toggleExpanded, toggleOpen } from "./panel-state.js";

const panel = (over = {}) => ({ open: true, expanded: false, tabs: ["terminal:a", "artifacts"], active: "artifacts", meta: { artifacts: { artifact: "doc", page: 4 } }, ...over });

test("expanding an artifact puts it in full screen, and back in the panel on the same page", () => {
  const full = toggleExpanded(panel());
  assert.equal(fullArtifact(full), "doc");
  const back = toggleExpanded(full);
  assert.equal(fullArtifact(back), undefined);
  assert.equal(back.open && !back.expanded && back.active === "artifacts", true);
  assert.equal(back.meta.artifacts.page, 4);
});

test("other tabs and the artifact list only widen the panel", () => {
  const terminal = toggleExpanded(panel({ active: "terminal:a" }));
  assert.equal(terminal.expanded, true);
  assert.equal(fullArtifact(terminal), undefined);
  assert.equal(fullArtifact(toggleExpanded(panel({ meta: {} }))), undefined);
});

test("changing tab in full screen stays in full screen", () => {
  const terminal = front(toggleExpanded(panel()), "terminal:a");
  assert.equal(fullArtifact(terminal), undefined);
  assert.equal(terminal.expanded, true);
  assert.equal(fullArtifact(front(terminal, "artifacts")), "doc");
});

test("a tab the agent opens waits behind the artifact", () => {
  const full = toggleExpanded(panel());
  const behind = settle({ ...full, active: "terminal:a" });
  assert.equal(fullArtifact(behind), "doc");
  assert.equal(toggleExpanded(behind).active, "artifacts");
});

test("closing the panel leaves full screen, and it opens again at its usual width", () => {
  const closed = toggleOpen(toggleExpanded(panel()));
  assert.equal(closed.open, false);
  assert.equal(fullArtifact(closed), undefined);
  assert.equal(fullArtifact(toggleOpen(closed)), undefined);
});

test("opening in the panel on purpose does not keep the full screen", () => {
  const s = front(toggleExpanded(panel()), "artifacts", { artifact: "doc" }, false);
  assert.equal(s.expanded, false);
  assert.equal(fullArtifact(s), undefined);
});
