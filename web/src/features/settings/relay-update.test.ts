// @ts-nocheck -- runs with node:test; the project has no @types/node
import assert from "node:assert/strict";
import test from "node:test";
import { retryNode, takesOwnership } from "./relay-update.js";

const fromOther = { owner_node: "A", is_owner: false };
const fromOwner = { owner_node: "A", is_owner: true };

test("una actualización en el propietario no cambia de propietario", () => {
  assert.equal(takesOwnership({ action: "update", node: "A" }, fromOther), false);
  assert.equal(takesOwnership({ action: "update" }, fromOwner), false);
});

test("una actualización en otro nodo lo hace propietario", () => {
  assert.equal(takesOwnership({ action: "update", node: "B" }, fromOther), true);
  assert.equal(takesOwnership({ action: "update", node: "B" }, fromOwner), true);
  assert.equal(takesOwnership({ action: "update" }, fromOther), true);
});

test("crear y eliminar no cambian de propietario", () => {
  assert.equal(takesOwnership({ action: "create" }, { is_owner: false }), false);
  assert.equal(takesOwnership({ action: "delete" }, fromOther), false);
});

test("reintentar una actualización sigue al propietario actual", () => {
  assert.equal(retryNode({ action: "update", node: "A" }, { owner_node: "B", is_owner: true }, false), "B");
  assert.equal(retryNode({ action: "update", node: "B" }, fromOther, true), "B");
  assert.equal(retryNode({ action: "delete" }, fromOther, false), undefined);
});
