// @ts-nocheck -- runs with node:test; the project has no @types/node
import { test } from "node:test";
import assert from "node:assert/strict";
import { composeInstructions, instructionsDirty, sameContent } from "./logic.js";

const doc = (body: string) => ({ body_md: body });

test("compose joins the general and code instructions in that order", () => {
  assert.equal(composeInstructions({ general: doc("General"), code: doc("Código") }), "General\n\nCódigo");
});

test("compose skips an empty document and trims the other", () => {
  assert.equal(composeInstructions({ general: doc("  \n"), code: doc("Solo código\n") }), "Solo código");
  assert.equal(composeInstructions({ general: doc("Solo general"), code: doc("") }), "Solo general");
});

test("compose with both documents empty installs nothing", () => {
  assert.equal(composeInstructions({ general: doc(""), code: doc("   ") }), "");
  assert.equal(composeInstructions(undefined), "");
});

test("dirty ignores a trailing newline but not a real edit", () => {
  assert.equal(instructionsDirty("texto\n", "texto"), false);
  assert.equal(instructionsDirty("texto", "texto\n"), false);
  assert.equal(instructionsDirty("texto editado", "texto"), true);
  assert.equal(instructionsDirty("", "texto"), true);
});

test("sameContent ignores line endings and trailing whitespace", () => {
  assert.equal(sameContent("a\r\nb\n", "a\nb"), true);
  assert.equal(sameContent(undefined, ""), true);
  assert.equal(sameContent("a\nb", "a\nc"), false);
});
