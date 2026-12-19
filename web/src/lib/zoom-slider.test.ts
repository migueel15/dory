// @ts-nocheck -- runs with node:test; the project has no @types/node
import { test } from "node:test";
import assert from "node:assert/strict";
import { zoomSliderPosition, zoomSliderValue } from "./zoom-slider.js";

test("ends and centre: valueLeft at 0, 100% at the centre, valueRight at 100", () => {
  for (const [left, right] of [[80, 200], [50, 200]]) {
    assert.equal(zoomSliderPosition(left, left, right), 0);
    assert.equal(zoomSliderPosition(100, left, right), 50);
    assert.equal(zoomSliderPosition(right, left, right), 100);
    assert.equal(zoomSliderValue(0, left, right), left);
    assert.equal(zoomSliderValue(50, left, right), 100);
    assert.equal(zoomSliderValue(100, left, right), right);
  }
});

test("each half is linear: midpoints sit at a quarter and three quarters", () => {
  assert.equal(zoomSliderPosition(90, 80, 200), 25);
  assert.equal(zoomSliderPosition(150, 80, 200), 75);
  assert.equal(zoomSliderPosition(75, 50, 200), 25);
  assert.equal(zoomSliderPosition(150, 50, 200), 75);
  assert.equal(zoomSliderValue(25, 80, 200), 90);
  assert.equal(zoomSliderValue(75, 80, 200), 150);
});

test("round trip through every integer value in range", () => {
  for (const [left, right] of [[80, 200], [50, 200]]) {
    for (let v = left; v <= right; v++) {
      assert.equal(zoomSliderValue(zoomSliderPosition(v, left, right), left, right), v);
    }
  }
});

test("positions outside the bar clamp to the ends", () => {
  assert.equal(zoomSliderValue(-10, 80, 200), 80);
  assert.equal(zoomSliderValue(110, 80, 200), 200);
  assert.equal(zoomSliderPosition(0, 80, 200), 0);
  assert.equal(zoomSliderPosition(999, 80, 200), 100);
});
