// @ts-nocheck -- runs with node:test; the project has no @types/node
import assert from "node:assert/strict";
import test from "node:test";
import { checkVegaSpec, visualKind } from "./visual-blocks.js";

test("visualKind recognizes mermaid and vega-lite aliases", () => {
  assert.equal(visualKind("mermaid"), "mermaid");
  assert.equal(visualKind("Mermaid"), "mermaid");
  assert.equal(visualKind(" vega-lite "), "vega-lite");
  assert.equal(visualKind("vegalite"), "vega-lite");
  assert.equal(visualKind("VEGALITE"), "vega-lite");
  assert.equal(visualKind("json"), undefined);
  assert.equal(visualKind(""), undefined);
  assert.equal(visualKind(undefined), undefined);
});

test("checkVegaSpec accepts valid inline spec", () => {
  const spec = {
    data: { values: [{ a: "A", b: 28 }] },
    mark: "bar",
    encoding: { x: { field: "a", type: "nominal" }, y: { field: "b", type: "quantitative" } },
  };
  assert.deepEqual(checkVegaSpec(JSON.stringify(spec)), { ok: true, spec });
});

test("checkVegaSpec rejects invalid JSON and non-objects", () => {
  assert.equal(checkVegaSpec("{bad json").ok, false);
  assert.equal(checkVegaSpec("[]").ok, false);
  assert.equal(checkVegaSpec("null").ok, false);
  assert.equal(checkVegaSpec('"hello"').ok, false);
  assert.equal(checkVegaSpec("42").ok, false);
});

test("checkVegaSpec rejects url keys at any nesting level", () => {
  const cases = [
    { data: { url: "https://example.com/data.json" }, mark: "bar" },
    {
      data: { values: [] },
      transform: [{ lookup: "id", from: { data: { url: "https://example.com/other.csv" }, key: "id" } }],
      mark: "point",
    },
    { data: { values: [{ img: "x" }] }, mark: "image", encoding: { url: { field: "img" } } },
    { layer: [{ data: { URL: "https://example.com/a.json" }, mark: "line" }] },
  ];
  for (const spec of cases) {
    const json = JSON.stringify(spec);
    const result = checkVegaSpec(json);
    assert.equal(result.ok, false, json);
    assert.match(result.error, /URL/i, json);
  }
});
