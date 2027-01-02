// @ts-nocheck -- runs with node:test; the project has no @types/node
import assert from "node:assert/strict";
import test from "node:test";
import { findBlocks, markBlocks } from "./block-mark.js";

const doc = ["Título", "Uno", "Dos", "Tres", "Uno"];

test("a mark follows its blocks when text is added above", () => {
  const mark = markBlocks(doc, { start: 1, end: 2 });
  assert.deepEqual(findBlocks(doc, mark), { start: 1, end: 2 });
  assert.deepEqual(findBlocks(["Nuevo", ...doc], mark), { start: 2, end: 3 });
});

test("repeated text resolves to the closest place", () => {
  assert.deepEqual(findBlocks(doc, markBlocks(doc, { start: 4, end: 4 })), { start: 4, end: 4 });
});

test("a block rewritten in place keeps its mark and a deleted one loses it", () => {
  const mark = markBlocks(doc, { start: 3, end: 3 });
  assert.deepEqual(findBlocks(["Título", "Uno", "Dos", "Tres, corregido", "Uno"], mark), { start: 3, end: 3 });
  assert.equal(findBlocks(["Título", "Uno", "Dos", "Uno"], mark), null);
});

test("a block without text is found by its place", () => {
  const withImage = ["Uno", "", "Dos"];
  assert.deepEqual(findBlocks(withImage, markBlocks(withImage, { start: 1, end: 1 })), { start: 1, end: 1 });
});
