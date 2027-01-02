// @ts-nocheck -- runs with node:test; the project has no @types/node
import { test } from "node:test";
import assert from "node:assert/strict";
import { backspacePairCode, enterPairCodeDigit, formatPairCode, pairCodeSlots, pairCodeValue } from "./pair-code.js";

const empty = ["", "", "", "", "", "", "", ""];

test("formatPairCode and pairCodeValue keep the XXXX-XXXX presentation", () => {
  assert.equal(formatPairCode("1234"), "1234-");
  assert.equal(formatPairCode("12345678"), "1234-5678");
  assert.equal(pairCodeValue(["1", "2", "3", "4", "5", "6", "7", "8"]), "1234-5678");
  assert.equal(pairCodeValue(["1", "2", "3", "4", "", "", "", ""]), "1234-");
});

test("pairCodeSlots splits a code into eight boxes ignoring separators", () => {
  assert.deepEqual(pairCodeSlots("1234-5678"), ["1", "2", "3", "4", "5", "6", "7", "8"]);
  assert.deepEqual(pairCodeSlots(" 12 34 56 78 "), ["1", "2", "3", "4", "5", "6", "7", "8"]);
  assert.deepEqual(pairCodeSlots("123"), ["1", "2", "3", "", "", "", "", ""]);
});

test("enterPairCodeDigit writes a digit and advances to the next box", () => {
  assert.deepEqual(enterPairCodeDigit(empty, 0, "1"), {
    slots: ["1", "", "", "", "", "", "", ""],
    focus: 1,
  });
  assert.deepEqual(enterPairCodeDigit(["1", "", "", "", "", "", "", ""], 1, "2"), {
    slots: ["1", "2", "", "", "", "", "", ""],
    focus: 2,
  });
  assert.deepEqual(enterPairCodeDigit(["1", "2", "3", "4", "5", "6", "7", ""], 7, "8"), {
    slots: ["1", "2", "3", "4", "5", "6", "7", "8"],
    focus: 7,
  });
});

test("enterPairCodeDigit spreads pasted digits consecutively from any box", () => {
  assert.deepEqual(enterPairCodeDigit(empty, 0, "12345678"), {
    slots: ["1", "2", "3", "4", "5", "6", "7", "8"],
    focus: 7,
  });
  assert.deepEqual(enterPairCodeDigit(empty, 4, "12345678"), {
    slots: ["1", "2", "3", "4", "5", "6", "7", "8"],
    focus: 7,
  });
  assert.deepEqual(enterPairCodeDigit(empty, 3, "1234 5678"), {
    slots: ["1", "2", "3", "4", "5", "6", "7", "8"],
    focus: 7,
  });
  assert.deepEqual(enterPairCodeDigit(empty, 0, "1234").slots, ["1", "2", "3", "4", "", "", "", ""]);
  assert.deepEqual(enterPairCodeDigit(empty, 0, "1234").focus, 4);
  assert.deepEqual(enterPairCodeDigit(empty, 4, "5678").slots, ["", "", "", "", "5", "6", "7", "8"]);
  assert.equal(enterPairCodeDigit(empty, 4, "5678").focus, 7);
  assert.deepEqual(enterPairCodeDigit(["1", "2", "3", "4", "", "", "", ""], 5, "56").slots, ["1", "2", "3", "4", "", "5", "6", ""]);
  // A partial paste at the last box never overwrites earlier boxes.
  assert.deepEqual(enterPairCodeDigit(["1", "2", "3", "4", "5", "6", "7", ""], 7, "90"), {
    slots: ["1", "2", "3", "4", "5", "6", "7", "9"],
    focus: 7,
  });
});

test("backspacePairCode clears the current digit or moves back when it is empty", () => {
  const typed = ["1", "2", "3", "4", "", "", "", ""];
  assert.deepEqual(backspacePairCode(typed, 3), {
    slots: ["1", "2", "3", "", "", "", "", ""],
    focus: 3,
  });
  assert.deepEqual(backspacePairCode(typed, 4), {
    slots: ["1", "2", "3", "", "", "", "", ""],
    focus: 3,
  });
  assert.deepEqual(backspacePairCode(["1", "2", "", "", "", "", "", ""], 2), {
    slots: ["1", "", "", "", "", "", "", ""],
    focus: 1,
  });
  assert.deepEqual(backspacePairCode(empty, 4), {
    slots: empty,
    focus: 3,
  });
});
