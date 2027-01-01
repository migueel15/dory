// @ts-nocheck -- runs with node:test; the project has no @types/node
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildIndex, searchIndex } from "./palette-search.js";

const find = (items, query) => searchIndex(buildIndex(items), query).items.map((i) => i.title);

test("ignora mayúsculas y tildes y pide todas las palabras", () => {
  const items = [{ title: "Revisión del menú" }, { title: "Revisión de la barra" }];
  assert.deepEqual(find(items, "MENU  revision"), ["Revisión del menú"]);
  assert.deepEqual(find(items, "  "), []);
});

test("ordena por lo bien que coincide y conserva el orden de partida", () => {
  const items = [
    { title: "Otro", keywords: "panel" },
    { title: "Subpaneles" },
    { title: "El panel de comandos" },
    { title: "Panel viejo" },
    { title: "Panel nuevo" },
  ];
  assert.deepEqual(find(items, "panel"), ["Panel viejo", "Panel nuevo", "El panel de comandos", "Subpaneles", "Otro"]);
});

test("busca por número, y «#» solo busca números", () => {
  const items = [{ title: "Versión 12" }, { title: "Lejana", number: 120 }, { title: "Exacta", number: 12 }];
  assert.deepEqual(find(items, "#12"), ["Exacta", "Lejana"]);
  assert.deepEqual(find(items, "12"), ["Exacta", "Versión 12", "Lejana"]);
});

test("best dice qué grupo coincide mejor", () => {
  const best = (title, query) => searchIndex(buildIndex([{ title }]), query).best;
  assert.ok(best("Ajustes", "aju") < best("Abrir ajustes", "aju"));
  assert.ok(best("Abrir ajustes", "aju") < best("Nada", "aju"));
});
