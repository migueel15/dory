import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PersistedClient } from "@tanstack/react-query-persist-client";
import { createCacheWriter } from "./query-cache-writer";

function makeClient(queries: Array<{ hash: string; dataUpdatedAt: number; data?: unknown }>, buster = "v1"): PersistedClient {
  return {
    timestamp: Date.now(),
    buster,
    clientState: {
      mutations: [],
      queries: queries.map((q) => ({
        queryKey: [q.hash],
        queryHash: q.hash,
        state: {
          data: q.data ?? q.hash,
          dataUpdateCount: 1,
          dataUpdatedAt: q.dataUpdatedAt,
          error: null,
          errorUpdateCount: 0,
          errorUpdatedAt: 0,
          fetchFailureCount: 0,
          fetchFailureReason: null,
          fetchMeta: null,
          isInvalidated: false,
          status: "success" as const,
          fetchStatus: "idle" as const,
        },
      })),
    },
  };
}

function makeStorage() {
  const puts: string[] = [];
  let deletes = 0;
  let value: string | undefined;
  return {
    puts,
    get deletes() { return deletes; },
    get value() { return value; },
    storage: {
      put: vi.fn(async (raw: string, isCurrent: () => boolean) => {
        if (!isCurrent()) return false;
        puts.push(raw);
        value = raw;
        return true;
      }),
      delete: vi.fn(async () => {
        deletes++;
        value = undefined;
      }),
    },
  };
}

describe("createCacheWriter", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("does not write again when kept data signature is unchanged", async () => {
    const store = makeStorage();
    const writer = createCacheWriter({ storage: store.storage });

    writer.persistClient(makeClient([{ hash: '["me"]', dataUpdatedAt: 100 }]));
    await vi.advanceTimersByTimeAsync(10_000);
    expect(store.puts).toHaveLength(1);

    writer.persistClient(makeClient([{ hash: '["me"]', dataUpdatedAt: 100 }]));
    await vi.advanceTimersByTimeAsync(10_000);
    expect(store.puts).toHaveLength(1);
  });

  it("cancels a pending write if the signature returns to the written one", async () => {
    const store = makeStorage();
    const writer = createCacheWriter({ storage: store.storage });

    writer.persistClient(makeClient([{ hash: '["me"]', dataUpdatedAt: 100 }]));
    await vi.advanceTimersByTimeAsync(10_000);
    expect(store.puts).toHaveLength(1);

    writer.persistClient(makeClient([{ hash: '["me"]', dataUpdatedAt: 200 }]));
    await vi.advanceTimersByTimeAsync(5_000);
    writer.persistClient(makeClient([{ hash: '["me"]', dataUpdatedAt: 100 }]));
    await vi.advanceTimersByTimeAsync(10_000);
    expect(store.puts).toHaveLength(1);
  });

  it("groups multiple changes into one write with the latest value", async () => {
    const store = makeStorage();
    const writer = createCacheWriter({ storage: store.storage });

    writer.persistClient(makeClient([{ hash: '["me"]', dataUpdatedAt: 1, data: "first" }]));
    await vi.advanceTimersByTimeAsync(3_000);
    writer.persistClient(makeClient([{ hash: '["me"]', dataUpdatedAt: 2, data: "second" }]));
    await vi.advanceTimersByTimeAsync(3_000);
    writer.persistClient(makeClient([{ hash: '["me"]', dataUpdatedAt: 3, data: "latest" }]));

    expect(store.puts).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(4_000);
    expect(store.puts).toHaveLength(1);
    const saved = JSON.parse(store.puts[0]) as PersistedClient;
    expect(saved.clientState.queries[0].state.data).toBe("latest");
  });

  it("flushes pending write immediately", async () => {
    const store = makeStorage();
    const writer = createCacheWriter({ storage: store.storage });

    writer.persistClient(makeClient([{ hash: '["me"]', dataUpdatedAt: 1, data: "flushed" }]));
    expect(store.puts).toHaveLength(0);

    await writer.flush();
    expect(store.puts).toHaveLength(1);
    const saved = JSON.parse(store.puts[0]) as PersistedClient;
    expect(saved.clientState.queries[0].state.data).toBe("flushed");
  });

  it("retries after a failed write", async () => {
    const store = makeStorage();
    store.storage.put.mockRejectedValueOnce(new Error("disk full"));
    const writer = createCacheWriter({ storage: store.storage });

    const client = makeClient([{ hash: '["me"]', dataUpdatedAt: 1 }]);
    writer.persistClient(client);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(store.puts).toHaveLength(0);

    writer.persistClient(client);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(store.puts).toHaveLength(1);
  });

  it("cancels a pending write on removeClient and allows writing again after", async () => {
    const store = makeStorage();
    const writer = createCacheWriter({ storage: store.storage });

    writer.persistClient(makeClient([{ hash: '["me"]', dataUpdatedAt: 1 }]));
    await writer.removeClient();
    await vi.advanceTimersByTimeAsync(10_000);

    expect(store.puts).toHaveLength(0);
    expect(store.deletes).toBe(1);

    writer.persistClient(makeClient([{ hash: '["me"]', dataUpdatedAt: 1 }]));
    await vi.advanceTimersByTimeAsync(10_000);
    expect(store.puts).toHaveLength(1);
  });

  it("does not recreate cache if removeClient runs during an in-flight write", async () => {
    let resolvePut!: (wrote: boolean) => void;
    let storedValue: string | undefined;
    let putCalls = 0;

    const writer = createCacheWriter({
      storage: {
        put: async (raw, isCurrent) => {
          putCalls++;
          const ok = await new Promise<boolean>((resolve) => {
            resolvePut = resolve;
          });
          if (!ok || !isCurrent()) return false;
          storedValue = raw;
          return true;
        },
        delete: async () => {
          storedValue = undefined;
        },
      },
    });

    writer.persistClient(makeClient([{ hash: '["me"]', dataUpdatedAt: 1 }]));
    const flushPromise = writer.flush();
    await Promise.resolve();
    expect(putCalls).toBe(1);

    const removePromise = writer.removeClient();
    resolvePut(true);
    await Promise.all([flushPromise, removePromise]);

    expect(storedValue).toBeUndefined();

    // Signature must not have been recorded, so the same client persists again.
    writer.persistClient(makeClient([{ hash: '["me"]', dataUpdatedAt: 1 }]));
    const secondFlush = writer.flush();
    await Promise.resolve();
    expect(putCalls).toBe(2);
    resolvePut(true);
    await secondFlush;
    expect(storedValue).toBeDefined();
  });
});
