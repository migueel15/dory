// @ts-nocheck -- runs with node:test; the project has no @types/node
import { test } from "node:test";
import assert from "node:assert/strict";
import { normalizeInput, normalizeNodeSettings } from "./input-normalize.js";

const chord = { code: "KeyK", ctrl: true, alt: false, shift: false, meta: false };

test("normalizeInput fills an absent or null input", () => {
  assert.deepEqual(normalizeInput(undefined), { shortcuts: {}, dictation: { model: "" } });
  assert.deepEqual(normalizeInput(null), { shortcuts: {}, dictation: { model: "" } });
});

test("normalizeInput tolerates a partial input", () => {
  assert.deepEqual(normalizeInput({ dictation: { model: "nemotron" } }), { shortcuts: {}, dictation: { model: "nemotron" } });
  assert.deepEqual(normalizeInput({ shortcuts: { palette: chord } }), { shortcuts: { palette: chord }, dictation: { model: "" } });
});

test("normalizeInput keeps the chosen values when a patch is partial", () => {
  const current = normalizeInput({ shortcuts: { palette: chord }, dictation: { model: "nemotron" } });
  const patched = normalizeInput({ shortcuts: { ...current.shortcuts, dictation: chord } }, current);
  assert.deepEqual(patched.shortcuts, { palette: chord, dictation: chord });
  assert.equal(patched.dictation.model, "nemotron");
});

test("normalizeNodeSettings keeps an absent input for the first-use migration", () => {
  assert.equal(normalizeNodeSettings({}).input, undefined);
  assert.equal(normalizeNodeSettings({ input: null }).input, null);
  assert.deepEqual(normalizeNodeSettings({ input: { shortcuts: null, dictation: null } }).input, { shortcuts: {}, dictation: { model: "" } });
});
