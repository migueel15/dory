// @ts-nocheck -- runs with node:test; the project has no @types/node
import { test } from "node:test";
import assert from "node:assert/strict";
import { artifactOf, front, settle, swap, toggleExpanded, toggleOpen, upgrade } from "./panel-state.js";

const doc = "artifacts:doc", pdf = "artifacts:pdf";
const panel = (over = {}) => ({ open: true, expanded: false, tabs: ["terminal:a", doc], active: doc, meta: { [doc]: { page: 4 } }, ...over });

test("expanding an artifact puts it in full screen, and back in the panel on the same page", () => {
  const full = toggleExpanded(panel());
  assert.equal(full.full, doc);
  const back = toggleExpanded(full);
  assert.equal(back.full, undefined);
  assert.equal(back.open && !back.expanded && back.active === doc, true);
  assert.equal(back.meta[doc].page, 4);
});

test("other tabs and the artifact list only widen the panel", () => {
  const terminal = toggleExpanded(panel({ active: "terminal:a" }));
  assert.equal(terminal.expanded, true);
  assert.equal(terminal.full, undefined);
  assert.equal(toggleExpanded(panel({ tabs: ["artifacts"], active: "artifacts" })).full, undefined);
});

test("changing tab in full screen stays in full screen", () => {
  const terminal = front(toggleExpanded(panel()), "terminal:a");
  assert.equal(terminal.full, undefined);
  assert.equal(terminal.expanded, true);
  assert.equal(front(terminal, doc).full, doc);
});

test("each artifact has its own tab", () => {
  const two = front(toggleExpanded(panel()), pdf);
  assert.deepEqual(two.tabs, ["terminal:a", doc, pdf]);
  assert.equal(two.full, pdf);
  assert.equal(artifactOf(two.full), "pdf");
  assert.equal(front(two, doc).meta[doc].page, 4);
});

test("the list turns into the artifact chosen in it, without repeating it", () => {
  const list = panel({ tabs: ["artifacts", "terminal:a"], active: "artifacts" });
  assert.deepEqual(swap(list, "artifacts", doc).tabs, [doc, "terminal:a"]);
  const open = swap(panel({ tabs: [doc, "artifacts"], active: "artifacts" }), "artifacts", doc);
  assert.deepEqual(open.tabs, [doc]);
  assert.equal(open.active, doc);
  assert.equal(swap({ ...list, expanded: true }, "artifacts", doc).full, doc);
});

test("a tab the agent opens waits behind the artifact", () => {
  const full = toggleExpanded(panel());
  const behind = settle({ ...full, tabs: [...full.tabs, pdf], active: pdf });
  assert.equal(behind.full, doc);
  assert.equal(toggleExpanded(behind).active, doc);
});

test("only its own buttons take an artifact out of full screen", () => {
  const hidden = settle({ ...toggleExpanded(panel()), open: false, expanded: false });
  assert.equal(hidden.open && hidden.expanded && hidden.full === doc, true);
});

test("closing the panel or the tab leaves full screen", () => {
  const closed = toggleOpen(toggleExpanded(panel()));
  assert.equal(closed.open, false);
  assert.equal(closed.full, undefined);
  assert.equal(toggleOpen(closed).expanded, false);
  assert.equal(settle({ ...toggleExpanded(panel()), tabs: ["terminal:a"], active: "terminal:a" }).full, undefined);
});

test("opening in the panel on purpose does not keep the full screen", () => {
  const s = front(toggleExpanded(panel()), doc, undefined, false);
  assert.equal(s.expanded, false);
  assert.equal(s.full, undefined);
});

test("a panel saved with a single tab for artifacts keeps the open one", () => {
  const s = upgrade({ open: true, tabs: ["diff", "artifacts"], active: "artifacts", meta: { artifacts: { artifact: "doc", full: true, page: 2 } } });
  assert.deepEqual(s.tabs, ["diff", doc]);
  assert.equal(s.active, doc);
  assert.equal(s.full, doc);
  assert.deepEqual(s.meta, { [doc]: { page: 2 } });
  assert.deepEqual(upgrade(panel()), panel());
});
