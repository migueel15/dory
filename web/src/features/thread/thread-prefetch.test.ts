import { describe, expect, it, vi } from "vitest";
import { createThreadPrefetcher } from "./thread-prefetch";

function makeFakeClock() {
  let nextId = 1;
  const timers = new Map<number, { fn: () => void; ms: number }>();
  return {
    timers,
    setTimer: (fn: () => void, ms: number) => {
      const id = nextId++;
      timers.set(id, { fn, ms });
      return id;
    },
    clearTimer: (id: number) => {
      timers.delete(id);
    },
    fireAll: () => {
      const pending = Array.from(timers.entries());
      timers.clear();
      for (const [, t] of pending) t.fn();
    },
  };
}

describe("createThreadPrefetcher", () => {
  it("sends nothing on a quick pass over multiple rows", () => {
    const clock = makeFakeClock();
    const prefetch = vi.fn();
    const p = createThreadPrefetcher({ prefetch, ...clock });

    p.enter("a", "mouse");
    p.leave("a");
    p.enter("b", "mouse");
    p.leave("b");
    clock.fireAll();

    expect(prefetch).not.toHaveBeenCalled();
  });

  it("prefetches once after pausing on a row", () => {
    const clock = makeFakeClock();
    const prefetch = vi.fn();
    const p = createThreadPrefetcher({ prefetch, ...clock, delayMs: 120 });

    p.enter("t1", "mouse");
    expect(clock.timers.size).toBe(1);
    expect(Array.from(clock.timers.values())[0].ms).toBe(120);
    expect(prefetch).not.toHaveBeenCalled();

    clock.fireAll();
    expect(prefetch).toHaveBeenCalledTimes(1);
    expect(prefetch).toHaveBeenCalledWith("t1");
  });

  it("cancels the previous row when moving to another row", () => {
    const clock = makeFakeClock();
    const prefetch = vi.fn();
    const p = createThreadPrefetcher({ prefetch, ...clock });

    p.enter("t1", "mouse");
    p.enter("t2", "mouse");
    expect(clock.timers.size).toBe(1);

    clock.fireAll();
    expect(prefetch).toHaveBeenCalledTimes(1);
    expect(prefetch).toHaveBeenCalledWith("t2");
  });

  it("prefetches immediately on focus and ignores the active thread", () => {
    const clock = makeFakeClock();
    const prefetch = vi.fn();
    const p = createThreadPrefetcher({ prefetch, ...clock });

    p.setActive("open");
    p.focus("open");
    expect(prefetch).not.toHaveBeenCalled();

    p.focus("other");
    expect(prefetch).toHaveBeenCalledTimes(1);
    expect(prefetch).toHaveBeenCalledWith("other");
  });

  it("ignores touch pointers", () => {
    const clock = makeFakeClock();
    const prefetch = vi.fn();
    const p = createThreadPrefetcher({ prefetch, ...clock });

    p.enter("t1", "touch");
    expect(clock.timers.size).toBe(0);
    clock.fireAll();
    expect(prefetch).not.toHaveBeenCalled();
  });

  it("ignores the already open thread and cancels pending timer on setActive", () => {
    const clock = makeFakeClock();
    const prefetch = vi.fn();
    const p = createThreadPrefetcher({ prefetch, ...clock });

    p.setActive("t1");
    p.enter("t1", "mouse");
    expect(clock.timers.size).toBe(0);

    p.enter("t2", "mouse");
    expect(clock.timers.size).toBe(1);
    p.setActive("t2");
    expect(clock.timers.size).toBe(0);
    clock.fireAll();
    expect(prefetch).not.toHaveBeenCalled();
  });

  it("cancels pending timer on dispose", () => {
    const clock = makeFakeClock();
    const prefetch = vi.fn();
    const p = createThreadPrefetcher({ prefetch, ...clock });

    p.enter("t1", "mouse");
    expect(clock.timers.size).toBe(1);
    p.dispose();
    expect(clock.timers.size).toBe(0);
    clock.fireAll();
    expect(prefetch).not.toHaveBeenCalled();
  });
});
