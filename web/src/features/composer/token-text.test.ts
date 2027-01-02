// @ts-nocheck -- runs with node:test; the project has no @types/node
import assert from "node:assert/strict";
import { test } from "node:test";
import { GAP, TRAIL, mentionedArtifacts, outgoing, tokenKey, tokenRanges } from "./token-text.js";

const model = (effort) => ({ kind: "model", value: "x", label: "Opus 5.5", effort, send: `@claude/claude-opus-5-5 (${effort})` });

test("el modelo se ve con su nombre y se envía completo", () => {
  const key = tokenKey({}, "@claude/claude-opus-5-5 (low)", model("low"));
  assert.equal(key, `${GAP}Opus\u00a05.5${TRAIL}`);
  assert.equal(outgoing(`Usa ${key}, por favor`, { [key]: model("low") }), "Usa @claude/claude-opus-5-5 (low), por favor");
});

test("el mismo modelo con otro razonamiento no se confunde", () => {
  const low = tokenKey({}, "@m", model("low"));
  const tokens = { [low]: model("low") };
  const high = tokenKey(tokens, "@m", model("high"));
  assert.notEqual(low, high);
  assert.equal(tokenKey(tokens, "@m", model("low")), low);
  assert.equal(outgoing(`${low} y ${high}`, { ...tokens, [high]: model("high") }), "@claude/claude-opus-5-5 (low) y @claude/claude-opus-5-5 (high)");
});

test("dos archivos con el mismo nombre envían su ruta", () => {
  const a = { kind: "path", value: "a/x.ts" }, b = { kind: "path", value: "b/x.ts" };
  const ka = tokenKey({}, "@x.ts", a);
  const kb = tokenKey({ [ka]: a }, "@x.ts", b);
  assert.equal(kb, `${GAP}b/x.ts${TRAIL}`);
  assert.equal(outgoing(`${ka} ${kb}`, { [ka]: a, [kb]: b }), "@a/x.ts @b/x.ts");
});

test("un comando al inicio conserva su barra", () => {
  const t = { kind: "command", value: "review", send: "/review" };
  const key = tokenKey({}, "/review", t);
  assert.equal(outgoing(`${key} la PR`, { [key]: t }), "/review la PR");
});

test("los borradores anteriores siguen funcionando", () => {
  const tokens = { "@x.ts": { kind: "path", value: "a/x.ts" } };
  assert.equal(tokenRanges("@x.ts y @x.tsx", tokens).length, 1);
  assert.equal(outgoing("mira @x.ts", tokens), "mira @a/x.ts");
});

test("un hilo arrastrado se ve por su título y envía su id", () => {
  const t = { kind: "thread", value: "abc-123", label: "Hilo de prueba", send: "@hilo «Hilo de prueba» (id: abc-123)" };
  const key = tokenKey({}, t.send, t);
  assert.equal(key, `${GAP}Hilo\u00a0de\u00a0prueba${TRAIL}`);
  assert.equal(outgoing(`Revisa ${key} antes`, { [key]: t }), "Revisa @hilo «Hilo de prueba» (id: abc-123) antes");
});

test("los artefactos mencionados son los que siguen en el texto", () => {
  const t = { kind: "path", label: "Plan", value: "artefacto «Plan» (id: abc-123, pdf)" };
  const key = tokenKey({}, "@Plan", t);
  const tokens = { [key]: t, "@x.ts": { kind: "path", value: "a/x.ts" } };
  assert.deepEqual(mentionedArtifacts(`Mira ${key} y @x.ts`, tokens), ["abc-123"]);
  assert.deepEqual(mentionedArtifacts("Mira esto", tokens), []);
});
