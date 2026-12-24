import { describe, expect, it } from "vitest";
import { createSmoothTextController, rehypeFade, type SmoothTextScheduler } from "./stream";

function createFakeClock() {
  let time = 0;
  let nextFrame = 16;
  let nextId = 1;
  const pending = new Map<number, (now: number) => void>();

  const scheduler: SmoothTextScheduler = {
    now: () => time,
    requestFrame: (cb) => {
      const id = nextId++;
      pending.set(id, cb);
      return id;
    },
    cancelFrame: (id) => {
      pending.delete(id);
    },
  };

  const advance = (ms: number) => {
    const end = time + ms;
    while (nextFrame <= end) {
      time = nextFrame;
      nextFrame += 16;
      const callbacks = Array.from(pending.entries());
      pending.clear();
      for (const [, cb] of callbacks) cb(time);
    }
    time = end;
  };

  return { scheduler, advance, pendingCount: () => pending.size };
}

describe("createSmoothTextController", () => {
  it.each([10, 20, 30])("keeps revealing text when chunks arrive every %i ms", (intervalMs) => {
    const clock = createFakeClock();
    const shownValues: number[] = [];
    const controller = createSmoothTextController(0, (n) => shownValues.push(n), clock.scheduler);

    let length = 0;
    const totalMs = 1000;
    for (let t = 0; t < totalMs; t += intervalMs) {
      length += 20;
      controller.update(length, true);
      clock.advance(intervalMs);
    }

    const lastShown = shownValues[shownValues.length - 1] ?? 0;
    expect(shownValues.length).toBeGreaterThan(10);
    expect(lastShown).toBeGreaterThan(0);
    expect(lastShown).toBeLessThanOrEqual(length);
  });

  it("cancels the loop and shows all text when streaming ends", () => {
    const clock = createFakeClock();
    let shown = 0;
    const controller = createSmoothTextController(0, (n) => { shown = n; }, clock.scheduler);

    controller.update(200, true);
    expect(controller.isRunning()).toBe(true);
    expect(clock.pendingCount()).toBe(1);

    controller.update(200, false);
    expect(shown).toBe(200);
    expect(controller.isRunning()).toBe(false);
    expect(clock.pendingCount()).toBe(0);
  });

  it("stops the loop when there is no backlog left", () => {
    const clock = createFakeClock();
    let shown = 0;
    const controller = createSmoothTextController(0, (n) => { shown = n; }, clock.scheduler);

    controller.update(2, true);
    expect(controller.isRunning()).toBe(true);

    clock.advance(100);
    expect(shown).toBe(2);
    expect(controller.isRunning()).toBe(false);
    expect(clock.pendingCount()).toBe(0);
  });

  it("cancels on unmount and can restart cleanly afterwards", () => {
    const clock = createFakeClock();
    let shown = 0;
    const controller = createSmoothTextController(0, (n) => { shown = n; }, clock.scheduler);

    controller.update(100, true);
    expect(controller.isRunning()).toBe(true);

    controller.cancel();
    expect(controller.isRunning()).toBe(false);
    expect(clock.pendingCount()).toBe(0);

    // Simulates React StrictMode remount running the update effect again.
    controller.update(100, true);
    expect(controller.isRunning()).toBe(true);
    clock.advance(100);
    expect(shown).toBeGreaterThan(0);
  });

  it("does not replay existing text on mount and only animates new chunks", () => {
    const clock = createFakeClock();
    const shownValues: number[] = [];
    const controller = createSmoothTextController(30, (n) => shownValues.push(n), clock.scheduler);

    controller.update(30, true);
    expect(controller.isRunning()).toBe(false);
    expect(clock.pendingCount()).toBe(0);
    expect(shownValues).toEqual([]);

    controller.update(50, true);
    expect(controller.isRunning()).toBe(true);
    clock.advance(100);
    expect(shownValues.length).toBeGreaterThan(0);
    expect(shownValues[0]).toBeGreaterThan(30);
    expect(shownValues[shownValues.length - 1]).toBeLessThanOrEqual(50);
  });
});

describe("rehypeFade", () => {
  it("skips fade animation for words already present on mount, then fades new words", () => {
    const seen: number[] = [];
    const skipInitial = { current: true };
    const plugin = rehypeFade(seen, skipInitial)();

    const initialTree = { type: "root", children: [{ type: "text", value: "Ahora te aviso" }] };
    plugin(initialTree);
    expect(skipInitial.current).toBe(false);
    expect(initialTree.children.every((c) => c.type === "text")).toBe(true);

    const updatedTree = { type: "root", children: [{ type: "text", value: "Ahora te aviso cuando termine" }] };
    plugin(updatedTree);
    const elements = updatedTree.children.filter((c) => c.type === "element");
    expect(elements).toHaveLength(2);
    expect(elements.map((e) => e.children?.[0]?.value)).toEqual(["cuando", "termine"]);
  });
});
