// @ts-nocheck -- runs with node:test; the project has no @types/node
import { test } from "node:test";
import assert from "node:assert/strict";
import { applyPairCodeEdit, formatPairCode } from "./pair-code.js";

test("formatPairCode inserts the hyphen after the fourth digit", () => {
  assert.equal(formatPairCode(""), "");
  assert.equal(formatPairCode("123"), "123");
  assert.equal(formatPairCode("1234"), "1234-");
  assert.equal(formatPairCode("12345"), "1234-5");
  assert.equal(formatPairCode("12345678"), "1234-5678");
});

test("formatPairCode formats pasted codes and ignores separators and extra digits", () => {
  assert.equal(formatPairCode("1234 5678"), "1234-5678");
  assert.equal(formatPairCode("1234-5678"), "1234-5678");
  assert.equal(formatPairCode(" 12 34 56 78 "), "1234-5678");
  assert.equal(formatPairCode("ab12cd34ef56gh78ij"), "1234-5678");
  assert.equal(formatPairCode("1234-56789"), "1234-5678");
});

test("applyPairCodeEdit keeps the caret after the automatic hyphen", () => {
  assert.deepEqual(applyPairCodeEdit("", "1234", 4), { value: "1234-", caret: 5 });
  assert.deepEqual(applyPairCodeEdit("1234-", "12345", 5), { value: "1234-5", caret: 6 });
  assert.deepEqual(applyPairCodeEdit("", "12345678", 8), { value: "1234-5678", caret: 9 });
  assert.deepEqual(applyPairCodeEdit("", "1234 5678", 9), { value: "1234-5678", caret: 9 });
  assert.deepEqual(applyPairCodeEdit("1234-5678", "1345678", 1), { value: "1345-678", caret: 1 });
});

test("applyPairCodeEdit deletes the digit before a removed hyphen only on collapsed Backspace behind it", () => {
  const backspace = { inputType: "deleteContentBackward" };
  assert.deepEqual(applyPairCodeEdit("1234-", "1234", 4, { ...backspace, selectionStart: 5, selectionEnd: 5 }), { value: "123", caret: 3 });
  assert.deepEqual(applyPairCodeEdit("1234-5678", "12345678", 4, { ...backspace, selectionStart: 5, selectionEnd: 5 }), { value: "1235-678", caret: 3 });
  assert.deepEqual(applyPairCodeEdit("1234-5", "1234-", 5, { ...backspace, selectionStart: 6, selectionEnd: 6 }), { value: "1234-", caret: 5 });
  assert.deepEqual(applyPairCodeEdit("1234-5", "123", 3, { ...backspace, selectionStart: 3, selectionEnd: 3 }), { value: "123", caret: 3 });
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
