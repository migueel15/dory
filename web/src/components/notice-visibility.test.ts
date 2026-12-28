// @ts-nocheck -- runs with node:test; the project has no @types/node
import assert from "node:assert/strict";
import test from "node:test";
import { visibleNotices } from "./notice-visibility.js";

test("only the exact rendered result and expanded question acknowledge their events", async () => {
  const item = (dataset) => ({
    dataset, isConnected: true, getBoundingClientRect: () => ({ left: 0, bottom: 60, width: 100, height: 40 }),
    contains(node) { return this === node; }
  });
  const result = item({ noticeItem: "m" });
  const question = item({ noticeQuestion: "q" });
  const scroller = { scrollHeight: 200, clientHeight: 200, scrollTop: 0, querySelectorAll: () => [result] };
  const chat = {
    dataset: { chatScope: "t", noticeStatus: "idle", noticeActivity: "at" },
    querySelector: key => key === "[data-scroller]" ? scroller : question
  };
  let top = result;
  globalThis.document = { querySelectorAll: () => [chat], elementFromPoint: () => top };
  try {
    const expected = "9c8a3a8589a86603fd31b12a9cf4c8c5";
    assert.deepEqual([...await visibleNotices()], [expected]);
    result.dataset.noticeItem = "old";
    assert.equal((await visibleNotices()).has(expected), false);
    top = question;
    assert.deepEqual([...await visibleNotices()], ["32d7c0d75a9975d607fdf31977359efb"]);
    top = null; // Covered by a dialog.
    assert.equal((await visibleNotices()).size, 0);
    top = result;
    scroller.scrollHeight += 90;
    assert.equal((await visibleNotices()).size, 0);
  } finally { delete globalThis.document; }
});
