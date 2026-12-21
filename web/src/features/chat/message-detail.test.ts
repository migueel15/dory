import { describe, expect, it } from "vitest";
import type { Message } from "../../api/client";
import { mergeTurnFiles, turnDiff, turnDiffMessages, turnFiles } from "../../lib/turn-changes";
import {
  MissingMessageError,
  applyDetailMessages,
  chunkIds,
  covers,
  detailThreadId,
  rememberWhole,
  trimmedIds,
  validateFetchedMessages,
} from "./message-detail-logic";

const msg = (id: string, extra: Partial<Message> = {}): Message => ({
  id,
  thread_id: "t1",
  role: "tool",
  text: "",
  streaming: false,
  created_at: "2026-01-01T00:00:00Z",
  ...extra,
});

describe("message-detail pure logic", () => {
  it("asks only for trimmed unique ids", () => {
    const ms = [
      msg("a", { trimmed: true }),
      msg("b", { trimmed: false }),
      msg("a", { trimmed: true }),
      msg("c", { trimmed: true }),
      msg("d"),
    ];
    expect(trimmedIds(ms)).toEqual(["a", "c"]);
    expect(detailThreadId(ms)).toBe("t1");
  });

  it("returns no ids for untrimmed messages (old node without marks)", () => {
    const ms = [msg("a", { text: "full" }), msg("b", { text: "full" })];
    expect(trimmedIds(ms)).toEqual([]);
    expect(applyDetailMessages(ms, undefined)).toEqual(ms);
  });

  it("splits ids into chunks of at most 100", () => {
    const ids = Array.from({ length: 205 }, (_, i) => `m${i}`);
    const chunks = chunkIds(ids);
    expect(chunks.map((c) => c.length)).toEqual([100, 100, 5]);
  });

  it("throws MissingMessageError when the server omits a requested id", () => {
    expect(() => validateFetchedMessages(["a", "b"], [msg("a", { text: "ok" })])).toThrow(MissingMessageError);
  });

  it("applies fetched whole messages and falls back to placeholder", () => {
    const light = [msg("a", { trimmed: true }), msg("b", { trimmed: true }), msg("c", { text: "keep" })];
    const fetched = new Map([["a", msg("a", { text: "fetched" })]]);
    const fallback = new Map([["b", msg("b", { text: "cached" })]]);
    const out = applyDetailMessages(light, fetched, fallback);
    expect(out.map((m) => m.text)).toEqual(["fetched", "cached", "keep"]);
  });

  it("rebuilds turnFiles and turnDiff from whole messages", () => {
    const files = mergeTurnFiles([
      { path: "a.go", change: "update", added: 1, removed: 1, diff: "@@ -1 +1 @@\n-old\n+new" },
    ]);
    const diff = turnDiff(files);
    expect(diff).toContain("diff --git a/a.go b/a.go");
    expect(diff).toContain("-old");
    expect(diff).toContain("+new");
  });

  it("keeps the last whole copies within a limit and never a trimmed one", () => {
    const cache = new Map<string, Message>();
    rememberWhole(cache, msg("a"), 2);
    rememberWhole(cache, msg("b"), 2);
    rememberWhole(cache, msg("a", { text: "new" }), 2);
    rememberWhole(cache, msg("a", { trimmed: true }), 2);
    rememberWhole(cache, msg("c"), 2);
    expect([...cache.keys()]).toEqual(["a", "c"]);
    expect(cache.get("a")?.text).toBe("new");
  });

  it("waits for every message before showing a turn's diff", () => {
    const cache = new Map([["a", msg("a")]]);
    expect(covers(cache, ["a", "b"])).toBe(false);
    expect(covers(cache.set("b", msg("b")), ["a", "b"])).toBe(true);
  });

  it("rebuilds the diff of a turn without a changes message from its edits", () => {
    const edit = (id: string, diff?: string) => msg(id, {
      trimmed: !diff,
      tool: { kind: "edit", name: "Edit", files: [{ path: "a.go", change: "update", added: 1, removed: 0, diff }] },
    } as Partial<Message>);
    const light = [msg("u", { role: "user" }), edit("a"), msg("x"), edit("b")];
    const source = turnDiffMessages(light);
    expect(source.map((m) => m.id)).toEqual(["a", "b"]);
    const whole = applyDetailMessages(source, new Map([["a", edit("a", "@@ -1 +1 @@\n+one")], ["b", edit("b", "@@ -9 +9 @@\n+two")]]));
    expect(turnFiles(whole)[0]).toMatchObject({ path: "a.go", added: 2 });
    expect(turnDiff(turnFiles(whole))).toContain("+one\n@@ -9 +9 @@\n+two");
    expect(turnFiles(light)[0].added).toBe(2);
  });
});
