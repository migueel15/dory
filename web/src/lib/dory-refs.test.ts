// @ts-nocheck -- runs with node:test; the project has no @types/node
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  collectDoryRefs,
  doryRefStatus,
  doryRefTitle,
  extractDoryRefs,
  formatDoryRef,
  isDoryUuid,
  missingDoryRefs,
  parseDoryRef,
  resolveDoryUuid,
} from "./dory-refs.js";

const id = "123e4567-e89b-42d3-a456-426614174000";
const other = "223e4567-e89b-42d3-a456-426614174000";
const index = {
  threads: new Map([[id, { id, title: "Hilo real", status: "working", archived: false }]]),
  artifacts: new Map([[other, { id: other, title: "DOC sin título", kind: "document" }]]),
  tasks: new Map([["333e4567-e89b-42d3-a456-426614174000", { id: "333e4567-e89b-42d3-a456-426614174000", title: "Implementar", stage: "validating", column: "needs_you" }]]),
};

test("parseDoryRef acepta entidades y PRs/issues válidos", () => {
  assert.deepEqual(parseDoryRef(`dory://thread/${id}`), { kind: "thread", id });
  assert.deepEqual(parseDoryRef(`dory://artifact/${id.toUpperCase()}`), { kind: "artifact", id });
  assert.deepEqual(parseDoryRef(`dory://task/${id}`), { kind: "task", id });
  assert.deepEqual(parseDoryRef("dory://pull/migueel15/dory/849"), { kind: "pull", owner: "migueel15", repo: "dory", number: 849 });
  assert.deepEqual(parseDoryRef("dory://issue/o/r/12"), { kind: "issue", owner: "o", repo: "r", number: 12 });
  assert.equal(formatDoryRef(parseDoryRef(`dory://thread/${id}`)), `dory://thread/${id}`);
});

test("parseDoryRef rechaza UUIDs, números y esquemas inválidos", () => {
  for (const href of [
    "", "dory://thread/nope", "dory://thread/", "dory://thread/" + id + "/extra",
    "dory://pull/o/r/0", "dory://pull/o/r/abc", "dory://pull/o/r/1/x", "https://example.com",
    "dory://other/" + id,
  ]) {
    assert.equal(parseDoryRef(href), undefined, href);
  }
  assert.equal(isDoryUuid(id), true);
  assert.equal(isDoryUuid(id.slice(0, 35)), false);
  assert.equal(isDoryUuid("no-es-uuid"), false);
});

test("extractDoryRefs y collectDoryRefs deduplican enlaces de mensajes", () => {
  const text = [
    `Mira [Hilo](dory://thread/${id}) y [PR](dory://pull/o/r/3).`,
    `Otra vez [hilo](dory://thread/${id}) y un [inválido](dory://thread/nope).`,
  ].join("\n");
  const got = extractDoryRefs(text);
  assert.deepEqual(got, [{ kind: "thread", id }, { kind: "pull", owner: "o", repo: "r", number: 3 }]);
  const all = collectDoryRefs([text, `[Tarea](dory://task/${id})`]);
  assert.equal(all.length, 3);
  assert.deepEqual(all[2], { kind: "task", id });
});

test("missingDoryRefs solo devuelve ids ausentes de caché, ordenados", () => {
  const refs = collectDoryRefs([
    `[a](dory://thread/${id}) [b](dory://thread/${other})`,
    `[c](dory://artifact/${other}) [d](dory://task/${id}) [e](dory://task/${other})`,
    "[f](dory://pull/o/r/1)",
  ]);
  const missing = missingDoryRefs(refs, { threads: new Set([id]), artifacts: new Set(), tasks: new Set([other]) });
  assert.deepEqual(missing, { threads: [other], artifacts: [other], tasks: [id] });
});

test("resolveDoryUuid solo enriquece un UUID conocido y único", () => {
  assert.deepEqual(resolveDoryUuid(index, id), { kind: "thread", id });
  assert.deepEqual(resolveDoryUuid(index, other), { kind: "artifact", id: other });
  assert.equal(resolveDoryUuid(index, "unknown"), undefined);
  const ambiguous = { ...index, tasks: new Map([...index.tasks, [id, { id, title: "choque" }]]) };
  assert.equal(resolveDoryUuid(ambiguous, id), undefined);
});

test("presentación del chip: título, fallback y estado opcional", () => {
  const thread = { kind: "thread", id };
  assert.equal(doryRefTitle(thread, index, "texto viejo"), "Hilo real");
  assert.equal(doryRefTitle({ kind: "thread", id: other }, index, "texto"), "texto");
  assert.equal(doryRefTitle({ kind: "thread", id: other }, index), "Hilo");
  assert.equal(doryRefTitle({ kind: "artifact", id: id }, { ...index, artifacts: new Map([[id, { id, title: "Sin título" }]]) }, "etiqueta"), "etiqueta");
  assert.deepEqual(doryRefStatus(thread, index), { label: "En curso", tone: "info", mark: true });
  assert.deepEqual(doryRefStatus({ kind: "thread", id: other }, index), undefined);
  const task = doryRefStatus({ kind: "task", id: "333e4567-e89b-42d3-a456-426614174000" }, index);
  assert.deepEqual(task, { label: "Te necesita", tone: "warning", mark: true });
  assert.deepEqual(doryRefStatus({ kind: "thread", id }, { ...index, threads: new Map([[id, { id, title: "x", status: "idle" }]]) }), { label: "Inactivo", tone: "muted", mark: false });
});
