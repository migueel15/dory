import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { QueryClient } from "@tanstack/react-query";
import type { Thread, ThreadView } from "./types.gen";
import { qk } from "./queries/keys";
import {
  createThreadStateBatcher,
  listNeedsReload,
  mergeSummaryIntoView,
  patchThreadInList,
} from "./thread-patch";

function makeThread(overrides: Partial<Thread> = {}): Thread {
  return {
    id: "t1",
    node_id: "n1",
    project_id: "p1",
    task_id: null,
    task_linked_at: null,
    parent_id: null,
    origin_id: null,
    side_of: null,
    provider: "claude",
    model: "sonnet",
    effort: "medium",
    runtime_mode: "full-access",
    mode: "code",
    title: "Thread 1",
    kind: "implement",
    branch: "main",
    status: "idle",
    unread: false,
    pinned_at: null,
    read_at: "2026-01-01T00:00:00Z",
    last_activity_at: "2026-01-01T00:00:00Z",
    snoozed_until: null,
    settled_at: null,
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
    archived_at: null,
    ...overrides,
  };
}

function makeView(overrides: Partial<ThreadView> = {}): ThreadView {
  return {
    ...makeThread(),
    seq: 1,
    reported_settings: { provider: "claude", model: "sonnet", effort: "medium", runtime_mode: "full-access" },
    messages: [],
    queue: [],
    requests: null,
    running: true,
    worktree: "/tmp/wt",
    local: true,
    ...overrides,
  };
}

const flushMicrotasks = async () => {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
};

describe("patchThreadInList", () => {
  it("returns same reference when thread is absent or unchanged", () => {
    const t1 = makeThread({ id: "t1" });
    const list = [t1];
    expect(patchThreadInList(list, makeThread({ id: "t2" }))).toBe(list);
    expect(patchThreadInList(list, makeThread({ id: "t1" }))).toBe(list);
  });

  it("replaces the thread when a field changes", () => {
    const t1 = makeThread({ id: "t1", status: "idle" });
    const list = [t1];
    const next = makeThread({ id: "t1", status: "working" });
    const patched = patchThreadInList(list, next);
    expect(patched).not.toBe(list);
    expect(patched?.[0].status).toBe("working");
  });
});

describe("listNeedsReload", () => {
  it("returns false for plain state changes and true for structural changes", () => {
    const prev = makeThread();
    expect(listNeedsReload(prev, makeThread({ status: "working", unread: true }))).toBe(false);
    expect(listNeedsReload(prev, makeThread({ archived_at: "2026-01-02T00:00:00Z" }))).toBe(true);
    expect(listNeedsReload(prev, makeThread({ parent_id: "p2" }))).toBe(true);
    expect(listNeedsReload(prev, makeThread({ origin_id: "o2" }))).toBe(true);
    expect(listNeedsReload(prev, makeThread({ task_id: "task2" }))).toBe(true);
    expect(listNeedsReload(prev, makeThread({ project_id: "proj2" }))).toBe(true);
  });
});

describe("mergeSummaryIntoView", () => {
  it("merges metadata and keeps status and running owned by the stream", () => {
    const view = makeView({ status: "working", running: true, unread: false, title: "Old" });
    const summary = makeThread({
      status: "idle",
      unread: true,
      title: "New",
      read_at: "2026-01-02T00:00:00Z",
    });
    const res = mergeSummaryIntoView(view, summary);
    expect(res.refetch).toBe(false);
    expect(res.view.status).toBe("working");
    expect(res.view.running).toBe(true);
    expect(res.view.unread).toBe(true);
    expect(res.view.title).toBe("New");
    expect(res.view.read_at).toBe("2026-01-02T00:00:00Z");
  });

  it("requests refetch on error or waiting status", () => {
    const view = makeView({ status: "working" });
    expect(mergeSummaryIntoView(view, makeThread({ status: "error" })).refetch).toBe(true);
    expect(mergeSummaryIntoView(view, makeThread({ status: "waiting" })).refetch).toBe(true);
  });

  it("requests refetch while the view shows a block or pending settings", () => {
    const working = makeThread({ status: "working" });
    expect(mergeSummaryIntoView(makeView({ blocked_reason: "usage_limit" }), working).refetch).toBe(true);
    expect(mergeSummaryIntoView(makeView({ pending_settings: { model: "opus" } as ThreadView["pending_settings"] }), working).refetch).toBe(true);
  });

  it("requests refetch when archived_at or other shared field changes", () => {
    const view = makeView();
    expect(mergeSummaryIntoView(view, makeThread({ archived_at: "2026-01-02T00:00:00Z" })).refetch).toBe(true);
    expect(mergeSummaryIntoView(view, makeThread({ model: "opus" })).refetch).toBe(true);
  });
});

describe("createThreadStateBatcher", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("patches active list without refetching archived list on plain state change", async () => {
    const qc = new QueryClient();
    const t1 = makeThread({ id: "t1", status: "idle" });
    qc.setQueryData(qk.threads("all"), [t1]);
    qc.setQueryData(qk.threads("archived"), [makeThread({ id: "arch1", archived_at: "2026-01-01T00:00:00Z" })]);

    const invalidateSpy = vi.spyOn(qc, "invalidateQueries");
    const fetchSummary = vi.fn().mockResolvedValue([makeThread({ id: "t1", status: "working" })]);
    const batcher = createThreadStateBatcher({
      qc,
      fetchSummary,
      hasOpenStream: () => true,
    });

    batcher.add("t1");
    await vi.advanceTimersByTimeAsync(250);
    await flushMicrotasks();

    expect(fetchSummary).toHaveBeenCalledTimes(1);
    expect(qc.getQueryData<Thread[]>(qk.threads("all"))?.[0].status).toBe("working");
    expect(invalidateSpy).not.toHaveBeenCalledWith({ queryKey: qk.threads() });
    batcher.dispose();
  });

  it("reloads active list when thread is unknown and not archived", async () => {
    const qc = new QueryClient();
    qc.setQueryData(qk.threads("all"), [makeThread({ id: "other" })]);
    const invalidateSpy = vi.spyOn(qc, "invalidateQueries");

    const batcher = createThreadStateBatcher({
      qc,
      fetchSummary: vi.fn().mockResolvedValue([makeThread({ id: "new-id", archived_at: null })]),
      hasOpenStream: () => false,
    });

    batcher.add("new-id");
    await vi.advanceTimersByTimeAsync(250);
    await flushMicrotasks();

    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: qk.threads() });
    batcher.dispose();
  });

  it("reloads lists on archive/unarchive", async () => {
    const qc = new QueryClient();
    qc.setQueryData(qk.threads("all"), [makeThread({ id: "t1", archived_at: null })]);
    const invalidateSpy = vi.spyOn(qc, "invalidateQueries");

    const batcher = createThreadStateBatcher({
      qc,
      fetchSummary: vi.fn().mockResolvedValue([makeThread({ id: "t1", archived_at: "2026-01-02T00:00:00Z" })]),
      hasOpenStream: () => true,
    });

    batcher.add("t1");
    await vi.advanceTimersByTimeAsync(250);
    await flushMicrotasks();

    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: qk.threads() });
    batcher.dispose();
  });

  it("discards stale answer when another event arrives mid-flight", async () => {
    const qc = new QueryClient();
    qc.setQueryData(qk.threads("all"), [makeThread({ id: "t1", title: "v0" })]);

    let resolveFirst!: (rows: Thread[]) => void;
    let call = 0;
    const fetchSummary = vi.fn().mockImplementation(() => {
      call++;
      if (call === 1) {
        return new Promise<Thread[]>((r) => { resolveFirst = r; });
      }
      return Promise.resolve([makeThread({ id: "t1", title: "v2" })]);
    });

    const batcher = createThreadStateBatcher({
      qc,
      fetchSummary,
      hasOpenStream: () => true,
    });

    batcher.add("t1");
    await vi.advanceTimersByTimeAsync(250);
    expect(fetchSummary).toHaveBeenCalledTimes(1);

    // Another event arrives while the first fetch is in flight.
    batcher.add("t1");
    resolveFirst([makeThread({ id: "t1", title: "v1-stale" })]);
    await flushMicrotasks();

    expect(fetchSummary).toHaveBeenCalledTimes(2);
    expect(qc.getQueryData<Thread[]>(qk.threads("all"))?.[0].title).toBe("v2");
    batcher.dispose();
  });

  it("falls back to invalidating on failed fetch", async () => {
    const qc = new QueryClient();
    qc.setQueryData(qk.threads("all"), [makeThread({ id: "t1" })]);
    const invalidateSpy = vi.spyOn(qc, "invalidateQueries");

    const batcher = createThreadStateBatcher({
      qc,
      fetchSummary: vi.fn().mockRejectedValue(new Error("boom")),
      hasOpenStream: () => true,
    });

    batcher.add("t1");
    await vi.advanceTimersByTimeAsync(250);
    await flushMicrotasks();

    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: qk.threads() });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: qk.thread("t1") });
    batcher.dispose();
  });

  it("throttles board refreshes to once per 2s with a trailing refresh", async () => {
    const qc = new QueryClient();
    const invalidateSpy = vi.spyOn(qc, "invalidateQueries");
    const boardCalls = () => invalidateSpy.mock.calls.filter(([arg]) => (arg as { queryKey?: unknown[] }).queryKey?.[0] === "board").length;

    const batcher = createThreadStateBatcher({
      qc,
      fetchSummary: vi.fn().mockResolvedValue([makeThread({ id: "t1" })]),
      hasOpenStream: () => true,
    });

    batcher.add("t1");
    expect(boardCalls()).toBe(1);

    await vi.advanceTimersByTimeAsync(500);
    batcher.add("t1");
    await vi.advanceTimersByTimeAsync(500);
    batcher.add("t1");
    expect(boardCalls()).toBe(1);

    await vi.advanceTimersByTimeAsync(1000);
    expect(boardCalls()).toBe(2);
    batcher.dispose();
  });

  it("falls back to invalidating all thread lists when more than 10 ids arrive in a batch", async () => {
    const qc = new QueryClient();
    const invalidateSpy = vi.spyOn(qc, "invalidateQueries");
    const fetchSummary = vi.fn();

    const batcher = createThreadStateBatcher({
      qc,
      fetchSummary,
      hasOpenStream: () => true,
    });

    for (let i = 0; i < 11; i++) batcher.add(`t${i}`);
    await vi.advanceTimersByTimeAsync(250);
    await flushMicrotasks();

    expect(fetchSummary).not.toHaveBeenCalled();
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: qk.threads() });
    batcher.dispose();
  });
});
