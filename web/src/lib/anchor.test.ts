// @ts-nocheck -- runs with node:test; the project has no @types/node
import assert from "node:assert/strict";
import test from "node:test";
import { placeByTrigger, placeInArea, type Place } from "./anchor.js";

const view = { left: 8, top: 8, right: 992, bottom: 792 };
const box = (left: number, top: number, width = 100, height = 40) => ({ left, top, right: left + width, bottom: top + height });
const size = { width: 200, height: 300 };
const at = (place: Place, trigger = box(450, 380), s = size) => placeByTrigger(trigger, s, view, place, 6);

test("the twelve places around what opens it", () => {
  const spots: [Place, number, number][] = [
    ["top", 400, 74], ["top-right", 450, 74], ["top-left", 350, 74],
    ["bottom", 400, 426], ["bottom-right", 450, 426], ["bottom-left", 350, 426],
    ["right", 556, 250], ["right-down", 556, 380], ["right-up", 556, 120],
    ["left", 244, 250], ["left-down", 244, 380], ["left-up", 244, 120],
  ];
  for (const [place, left, top] of spots) {
    const r = at(place);
    assert.deepEqual([r.place, r.left, r.top], [place, left, top]);
  }
});

test("it takes the opposite side when it does not fit", () => {
  assert.equal(at("bottom-right", box(450, 700)).place, "top-right");
  assert.equal(at("right-down", box(880, 380)).place, "left-down");
});

test("it slides along to stay in the window", () => {
  assert.equal(at("bottom-right", box(880, 100)).left, 792);
  assert.equal(at("right-down", box(100, 700)).top, 492);
});

test("it goes below or above when it fits at neither side", () => {
  assert.equal(at("right-down", box(450, 100), { width: 600, height: 300 }).place, "bottom-right");
});

test("its height is cut to the larger room", () => {
  const r = at("bottom", box(450, 500), { width: 200, height: 900 });
  assert.deepEqual([r.place, r.maxHeight, r.top], ["top", 486, 8]);
});

test("it stays in the view when a keyboard covers what opens it", () => {
  const short = { ...view, bottom: 400 };
  const r = placeByTrigger(box(8, 700), { width: 200, height: 500 }, short, "top-right", 6);
  assert.deepEqual([r.place, r.top, r.maxHeight], ["top-right", 8, 392]);
});

test("once settled it keeps its side", () => {
  const r = placeByTrigger(box(450, 700), { width: 200, height: 20 }, view, "top-right", 6, 0, true);
  assert.deepEqual([r.place, r.top], ["top-right", 674]);
});

test("the spots of a zone", () => {
  const main = { left: 336, top: 0, right: 1000, bottom: 800 };
  const spot = (s: Parameters<typeof placeInArea>[3]) => { const r = placeInArea(main, size, view, s); return [r.left, r.top]; };
  assert.deepEqual(spot("bottom-left"), [344, 492]);
  assert.deepEqual(spot("top-right"), [792, 8]);
  assert.deepEqual(spot("center"), [568, 250]);
});
