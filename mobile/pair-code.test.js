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

test("applyPairCodeEdit keeps the caret and deletes across the hyphen without sticking", () => {
  assert.deepEqual(applyPairCodeEdit("", "1234", 4), { value: "1234-", caret: 5 });
  assert.deepEqual(applyPairCodeEdit("1234-", "12345", 5), { value: "1234-5", caret: 6 });
  assert.deepEqual(applyPairCodeEdit("", "12345678", 8), { value: "1234-5678", caret: 9 });
  assert.deepEqual(applyPairCodeEdit("1234-", "1234", 4), { value: "123", caret: 3 });
  assert.deepEqual(applyPairCodeEdit("1234-5678", "12345678", 4), { value: "1235-678", caret: 3 });
});
