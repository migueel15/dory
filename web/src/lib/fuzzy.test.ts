// @ts-nocheck -- runs with node:test; the project has no @types/node
import assert from "node:assert/strict";
import { test } from "node:test";
import { fuzzyFilter, fuzzyScore } from "./fuzzy.js";

test("fuzzyScore encuentra subsecuencias saltando separadores", () => {
  assert.notEqual(fuzzyScore("dorywo", "dory-workflow"), null);
  assert.notEqual(fuzzyScore("dwf", "dory-workflow"), null);
  assert.equal(fuzzyScore("dorywx", "dory-workflow"), null);
});

test("fuzzyScore ignora mayúsculas y tildes", () => {
  assert.notEqual(fuzzyScore("revis", "Revisión de PR"), null);
  assert.notEqual(fuzzyScore("codigo", "Código fuente"), null);
});

test("fuzzyFilter ordena mejores coincidencias primero", () => {
  const items = [
    { name: "proxmox-ops", desc: "administrar proxmox" },
    { name: "dory-workflow", desc: "flujo de trabajo" },
    { name: "dory-dev", desc: "instancia de desarrollo" },
  ];
  const res = fuzzyFilter(items, "dorywo", (i) => [i.name, i.desc]);
  assert.deepEqual(res.map((i) => i.name), ["dory-workflow"]);
});
