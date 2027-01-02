// @ts-nocheck -- runs with node:test; the project has no @types/node
import { test } from "node:test";
import assert from "node:assert/strict";
import { closeOnEscape, headerCards } from "./header-cards.js";

const closed = { task: false, captain: false };

test("opening one header card closes the other", () => {
  const task = headerCards(closed, { type: "task", open: true });
  const captain = headerCards(task, { type: "captain", open: true });
  assert.deepEqual(captain, { task: false, captain: true });
  assert.deepEqual(headerCards(captain, { type: "task", open: true }), { task: true, captain: false });
  assert.deepEqual(headerCards(captain, { type: "task", open: false }), captain);
});

test("a breakpoint change restores the task card without the captain one on top", () => {
  const captain = { task: false, captain: true };
  assert.deepEqual(headerCards(captain, { type: "restore", task: true }), { task: true, captain: false });
  assert.deepEqual(headerCards(captain, { type: "restore", task: false }), closed);
});

test("only Escape closes, and it returns the focus to the trigger", () => {
  const calls = [];
  const trigger = { focus: () => calls.push("focus") };
  closeOnEscape("Enter", () => calls.push("close"), trigger);
  assert.deepEqual(calls, []);
  closeOnEscape("Escape", () => calls.push("close"), trigger);
  assert.deepEqual(calls, ["close", "focus"]);
});
