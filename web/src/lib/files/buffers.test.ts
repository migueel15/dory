// @ts-nocheck -- runs with node:test; the project has no @types/node
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { fileBuffers } from "./buffers.js";

describe("files/buffers", () => {
  it("keeps the line to go to until the editor reaches it", (t) => {
    const tid = "test-thread-cursor";
    t.after(() => fileBuffers.reset(tid));
    fileBuffers.reset(tid);
    const file = () => fileBuffers.get(tid).files["a.ts"];

    fileBuffers.open(tid, "a.ts", { line: 12, end: 20 });
    fileBuffers.loaded(tid, "a.ts", { content: "hello", version: "v1", size: 5 });
    const first = file().cursor;
    assert.equal(first.line, 12);
    assert.equal(first.end, 20);

    // A newer jump is not lost when the previous one ends.
    fileBuffers.open(tid, "a.ts", { line: 3 });
    fileBuffers.reached(tid, "a.ts", first);
    assert.equal(file().cursor.line, 3);
    fileBuffers.reached(tid, "a.ts", file().cursor);
    assert.equal(file().cursor, undefined);
  });

  it("tracks open, dirty, save, own-save echo, and disk conflict", (t) => {
    const tid = "test-thread-1";
    let now = 10000;
    t.mock.method(Date, "now", () => now);
    t.after(() => fileBuffers.reset(tid));
    fileBuffers.reset(tid);

    fileBuffers.open(tid, "a.ts", { preview: true });
    assert.deepEqual(fileBuffers.get(tid).tabs, ["a.ts"]);
    assert.equal(fileBuffers.get(tid).files["a.ts"].preview, true);

    fileBuffers.loaded(tid, "a.ts", { content: "hello", version: "v1", size: 5 });
    assert.equal(fileBuffers.hasDirty(tid), false);

    // Editing marks dirty and pins the preview tab.
    fileBuffers.edit(tid, "a.ts", "hello world");
    assert.equal(fileBuffers.hasDirty(tid), true);
    assert.equal(fileBuffers.get(tid).files["a.ts"].preview, false);

    // Disk change while dirty sets disk banner without overwriting buffer.
    fileBuffers.diskChanged(tid, "a.ts", "v2");
    assert.equal(fileBuffers.get(tid).files["a.ts"].text, "hello world");
    assert.equal(fileBuffers.get(tid).files["a.ts"].disk?.version, "v2");

    // Saving clears dirty and records own-save version.
    fileBuffers.saved(tid, "a.ts", "hello world", "v3");
    assert.equal(fileBuffers.hasDirty(tid), false);
    assert.equal(fileBuffers.get(tid).files["a.ts"].disk, undefined);
    assert.equal(fileBuffers.isOwnSave(tid, "a.ts", "v3"), true);
    assert.equal(fileBuffers.isOwnSave(tid, "a.ts", "v4"), false);

    now += 5000;
    assert.equal(fileBuffers.isOwnSave(tid, "a.ts", "v3"), false);

    // Renaming moves the tab.
    fileBuffers.renamed(tid, "a.ts", "b.ts");
    assert.deepEqual(fileBuffers.get(tid).tabs, ["b.ts"]);
    assert.equal(fileBuffers.get(tid).active, "b.ts");

    fileBuffers.close(tid, "b.ts");
    assert.deepEqual(fileBuffers.get(tid).tabs, []);
    assert.equal(fileBuffers.get(tid).active, null);
  });
});
