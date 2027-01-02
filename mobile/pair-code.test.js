const test = require("node:test");
const assert = require("node:assert/strict");
const { formatPairCode, applyPairCodeEdit } = require("./www/pair-code.js");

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
  assert.deepEqual(applyPairCodeEdit("", "1234 5678", 9), { value: "1234-5678", caret: 9 });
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
