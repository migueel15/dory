import { describe, expect, it } from "vitest";
import {
  computeAnchors,
  initialStart,
  mountedStart,
  nextStart,
  wholeShift,
  type TurnItem,
} from "./progressive";

function makeTurns(sizes: number[]): TurnItem[] {
  const items: TurnItem[] = [];
  for (const size of sizes) {
    items.push({ role: "user" });
    for (let i = 1; i < size; i++) {
      items.push({ role: i % 2 === 0 ? "assistant" : "worked" });
    }
  }
  return items;
}

describe("progressive mount", () => {
  it("returns 0 for short threads", () => {
    const short = makeTurns([10, 10, 10, 10, 10, 10]); // 60 items
    expect(initialStart(short)).toBe(0);
    expect(initialStart(makeTurns([5, 5]))).toBe(0);
    expect(initialStart([])).toBe(0);
  });

  it("cuts only at a user turn boundary and takes at least ~30 items", () => {
    // 10 turns of 10 items each = 100 items
    const items = makeTurns(Array.from({ length: 10 }, () => 10));
    const start = initialStart(items);
    expect(start).toBe(70); // last 3 turns = 30 items
    expect(items[start].role).toBe("user");
  });

  it("mounts a huge turn whole without cutting inside it", () => {
    // First 2 turns of 10 items, last turn of 80 items = 100 items
    const items = makeTurns([10, 10, 80]);
    const start = initialStart(items);
    expect(start).toBe(20);
    expect(items[start].role).toBe("user");
    expect(items.length - start).toBe(80);
  });

  it("returns 0 when there are no user messages", () => {
    const items: TurnItem[] = Array.from({ length: 120 }, () => ({ role: "assistant" }));
    expect(initialStart(items)).toBe(0);
    expect(nextStart(items, 50)).toBe(0);
  });

  it("steps earlier batches on turn boundaries down to 0", () => {
    const items = makeTurns(Array.from({ length: 10 }, () => 10)); // 100 items
    const s0 = initialStart(items);
    const s1 = nextStart(items, s0);
    const s2 = nextStart(items, s1);
    const s3 = nextStart(items, s2);
    expect(s0).toBe(70);
    expect(s1).toBe(40);
    expect(s2).toBe(10);
    expect(s3).toBe(0);
    expect(items[s1].role).toBe("user");
    expect(items[s2].role).toBe("user");
    expect(nextStart(items, 0)).toBe(0);
  });

  it("never leaves the chat empty when items are removed", () => {
    const long = makeTurns(Array.from({ length: 10 }, () => 10));
    expect(mountedStart(long, 40)).toBe(40);
    expect(mountedStart(long, 0)).toBe(0);
    expect(mountedStart(long, 150)).toBe(70);
    expect(mountedStart(makeTurns([10, 10]), 80)).toBe(0);
    expect(mountedStart([], 80)).toBe(0);
  });

  it("keeps the exact same anchors for partial and full mounts", () => {
    const items = makeTurns(Array.from({ length: 10 }, () => 10));
    const fullAnchors = computeAnchors(items);
    const start = initialStart(items);
    expect(start).toBe(70);

    // Anchors from the full list sliced at start must match the full mount
    const tailSlice = fullAnchors.slice(start);
    expect(tailSlice[0]).toBe("8:0");
    expect(tailSlice[1]).toBe("8:1");
    expect(tailSlice[10]).toBe("9:0");
    expect(tailSlice[tailSlice.length - 1]).toBe("10:9");
  });
});

describe("wholeShift", () => {
  it.each([1, 1.25, 1.5, 2])("moves by whole device pixels at %s×, whatever the batches measure", (ratio) => {
    let padding = 0;
    for (const height of [7499.03, 6752.35, 6596.39, 0.5, 6678, 7234.55]) {
      const { pad, by } = wholeShift(height, padding, ratio);
      expect(by * ratio).toBeCloseTo(Math.round(by * ratio), 6);
      expect(pad + height - padding).toBeCloseTo(by, 1);
      expect(pad).toBeGreaterThanOrEqual(0);
      expect(pad).toBeLessThan(1 / ratio + 0.02);
      padding = pad;
    }
  });
});
