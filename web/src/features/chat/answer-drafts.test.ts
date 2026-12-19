// @ts-nocheck -- runs with node:test; the project has no @types/node
import assert from "node:assert/strict";
import test from "node:test";
import { packAnswers, readAnswers } from "./answer-drafts.js";

const box = (text, files = []) => ({ text, tokens: {}, files });

test("half-written answers survive being stored", () => {
  const file = { id: "f1", name: "a.txt", mime: "text/plain", path: "" };
  const draft = {
    current: "g1",
    progress: [["g1", { step: 1, picked: [["Rojo"], []] }]],
    writing: ["g1:1"],
    boxes: [["g1:1", box("Verde", [file])]],
  };
  const kept = packAnswers(draft.current, draft.progress, draft.writing, draft.boxes);
  assert.deepEqual(kept, draft);
  assert.deepEqual(readAnswers(JSON.parse(JSON.stringify(kept))), draft);
});

test("an untouched question leaves no draft", () => {
  assert.equal(packAnswers("g1", [["g1", { step: 0, picked: [[]] }]], ["g1:0"], [["g1:0", box("  ")]]), null);
  assert.deepEqual(packAnswers("", [], ["g1:0", "g2:0"], [["g1:0", box("a")]]).writing, ["g1:0"]);
});

test("malformed drafts are left out", () => {
  const malformed = {
    boxes: [["a"]],
    progress: [
      ["b", { step: -1, picked: [["Rojo"]] }],
      ["c", { step: 1, picked: [3] }],
    ],
  };
  for (const raw of [null, 3, "x", {}, malformed]) {
    assert.equal(readAnswers(raw), null);
  }
});
