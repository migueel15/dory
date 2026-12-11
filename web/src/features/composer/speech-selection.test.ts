// @ts-nocheck -- runs with node:test; the project has no @types/node
import { test } from "node:test";
import assert from "node:assert/strict";
import { dictationDestination, selectedSpeechModel } from "./speech-selection.js";

const catalog = {
  runtime: true,
  models: [
    { id: "a", name: "Modelo A", status: "installed" },
    { id: "b", name: "Modelo B", status: "installed" },
    { id: "c", name: "Modelo C", status: "available" },
  ],
};

test("selectedSpeechModel returns only the chosen installed model", () => {
  assert.equal(selectedSpeechModel(catalog, "b")?.id, "b");
  // Chosen but not installed: no silent fallback to a or b.
  assert.equal(selectedSpeechModel(catalog, "c"), undefined);
  // Nothing chosen: never pick one on the user's behalf.
  assert.equal(selectedSpeechModel(catalog, undefined), undefined);
  assert.equal(selectedSpeechModel({ runtime: false, models: catalog.models }, "a"), undefined);
});

test("dictationDestination labels this device, a node and an external server", () => {
  const nodes = [
    { value: "local", label: "Este nodo" },
    { value: "peer-1", label: "Casa" },
  ];
  assert.equal(dictationDestination("local", nodes), "En este dispositivo");
  assert.equal(dictationDestination("peer-1", nodes), "En el nodo Casa");
  assert.equal(dictationDestination("all", nodes), "En todos los nodos");
  assert.equal(dictationDestination("local", nodes, { remoteServer: true }), "Servidor remoto");
});
