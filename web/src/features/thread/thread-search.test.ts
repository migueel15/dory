// @ts-nocheck -- runs with node:test; the project has no @types/node
import { test } from "node:test";
import assert from "node:assert/strict";
import { indexThreads, searchThreads } from "./thread-search.js";

const thread = (id, title, extra = {}) => ({ id, title, created_at: "2026-01-01T00:00:00Z", ...extra });
const ids = (threads, query, limit) => searchThreads(indexThreads(threads, (t) => t.context ?? ""), query, limit).map((t) => t.id);

test("searchThreads ignora mayúsculas y tildes y pide todas las palabras", () => {
  const threads = [thread("a", "Revisión del menú"), thread("b", "Revisión de la barra")];
  assert.deepEqual(ids(threads, "MENU revision"), ["a"]);
  assert.deepEqual(ids(threads, "  "), []);
});

test("searchThreads pone antes el título, luego los activos y luego los recientes", () => {
  const threads = [
    thread("proyecto", "Otro", { context: "dory", last_activity_at: "2026-09-01T00:00:00Z" }),
    thread("rama", "Uno más", { branch: "fix/dory" }),
    thread("archivado", "Dory archivado", { archived_at: "2026-08-01T00:00:00Z", last_activity_at: "2026-08-01T00:00:00Z" }),
    thread("viejo", "Dory viejo", { last_activity_at: "2026-02-01T00:00:00Z" }),
    thread("nuevo", "Dory nuevo", { last_activity_at: "2026-03-01T00:00:00Z" }),
  ];
  assert.deepEqual(ids(threads, "dory"), ["nuevo", "viejo", "archivado", "proyecto", "rama"]);
  assert.deepEqual(ids(threads, "dory", 2), ["nuevo", "viejo"]);
});

test("indexThreads deja fuera los subagentes y no repite hilos", () => {
  const threads = [thread("a", "Dory"), thread("a", "Dory"), thread("hijo", "Dory", { parent_id: "a" })];
  assert.deepEqual(ids(threads, "dory"), ["a"]);
});
