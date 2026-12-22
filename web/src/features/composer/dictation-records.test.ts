// @ts-nocheck -- runs with node:test; the project has no @types/node
import assert from "node:assert/strict";
import test from "node:test";
import { expired, insertDictation, isActive, joinMessage, keepMs, pieceEnd, placeDictation, splitMessage } from "./dictation-records.js";

const at = (source: string, start = source.length, end = start) => ({ source, start, end });

test("inserts the speech where the cursor was", () => {
  assert.deepEqual(insertDictation(at("Hola adiós", 4), "qué tal"), { text: "Hola qué tal adiós", cursor: 12 });
  assert.equal(insertDictation(at("Hola"), "  ").text, "Hola");
});

test("a recovered text never replaces what was written meanwhile", () => {
  assert.equal(placeDictation("Hola", { draft: at("Hola"), text: "mundo" }).text, "Hola mundo");
  assert.equal(placeDictation("Otra cosa", { draft: at("Hola", 0), text: "mundo" }).text, "Otra cosa mundo");
  assert.equal(placeDictation("", { text: "mundo" }).text, "mundo");
});

test("the message sent later equals the one the box would send", () => {
  const draft = at("Mira esto, gracias", 4);
  const render = (text: string) => `> cita\n\n${text.trim()}`;
  const outbound = splitMessage(draft, render);
  assert.equal(joinMessage(outbound, " el fallo "), render(insertDictation(draft, "el fallo").text));
});

test("without speech only what was written is sent", () => {
  assert.equal(joinMessage(splitMessage(at("Hola"), (text) => text), ""), "Hola");
  assert.equal(joinMessage(splitMessage(at(""), (text) => text), ""), "");
});

test("cuts long audio in its quietest moment", () => {
  const samples = new Int16Array(60_000).fill(1000);
  samples.fill(0, 30_000, 34_000);
  const end = pieceEnd(samples, 40_000, 16_000);
  assert.ok(end >= 30_000 && end <= 34_000, `cut at ${end}`);
  assert.equal(pieceEnd(samples, 60_000, 16_000), 60_000);
});

test("a dictation waiting for the network does not lock its box", () => {
  assert.equal(isActive({ id: "a", created: 0, state: "recorded" }), true);
  assert.equal(isActive({ id: "a", created: 0, state: "recorded", wait: "foreground" }), false);
  assert.equal(isActive({ id: "a", created: 0, state: "failed", wait: "network" }), false);
});

test("nothing is kept for more than a day", () => {
  assert.equal(expired(0, keepMs - 1), false);
  assert.equal(expired(0, keepMs), true);
});
