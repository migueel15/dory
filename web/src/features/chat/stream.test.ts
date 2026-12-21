import { describe, expect, it } from "vitest";
import { createSmoothTextController, type SmoothTextScheduler } from "./stream";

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
});
