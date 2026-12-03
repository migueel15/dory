// @ts-nocheck -- runs with node:test; the project has no @types/node
import assert from "node:assert/strict";
import test from "node:test";
import { containBox, normalizedToPixelRect, scaleDimensions, selectionToNormalized } from "./zone-capture.js";

test("containBox centers letterboxed landscape content in a taller container", () => {
  const box = containBox({ w: 400, h: 400 }, { w: 1000, h: 500 });
  assert.deepEqual(box, { x: 0, y: 100, w: 400, h: 200 });
});

test("containBox centers pillarboxed portrait content in a wider container", () => {
  const box = containBox({ w: 800, h: 400 }, { w: 400, h: 800 });
  assert.deepEqual(box, { x: 300, y: 0, w: 200, h: 400 });
});

test("selectionToNormalized accounts for object-contain letterboxing and clamps to content", () => {
  // Content box is { x: 0, y: 100, w: 400, h: 200 }
  const norm = selectionToNormalized(
    { x: 100, y: 50, w: 200, h: 150 },
    { w: 400, h: 400 },
    { w: 1000, h: 500 },
  );
  assert.ok(norm);
  assert.equal(norm.x, 0.25);
  assert.equal(norm.y, 0);
  assert.equal(norm.w, 0.5);
  assert.equal(norm.h, 0.5);
});

test("selectionToNormalized returns null when selection lies entirely in letterbox area", () => {
  const norm = selectionToNormalized(
    { x: 10, y: 10, w: 50, h: 50 },
    { w: 400, h: 400 },
    { w: 1000, h: 500 },
  );
  assert.equal(norm, null);
});

test("normalizedToPixelRect maps to native pixels with minimum 1x1", () => {
  assert.deepEqual(
    normalizedToPixelRect({ x: 0.1, y: 0.2, w: 0.5, h: 0.25 }, { w: 1000, h: 800 }),
    { x: 100, y: 160, w: 500, h: 200 },
  );
  assert.deepEqual(
    normalizedToPixelRect({ x: 0.999, y: 0.999, w: 0.0001, h: 0.0001 }, { w: 100, h: 100 }),
    { x: 99, y: 99, w: 1, h: 1 },
  );
});

test("scaleDimensions downscales longest edge to maxDim without upscaling", () => {
  assert.deepEqual(scaleDimensions({ w: 2560, h: 1440 }, 1280), { w: 1280, h: 720 });
  assert.deepEqual(scaleDimensions({ w: 800, h: 600 }, 1280), { w: 800, h: 600 });
});
