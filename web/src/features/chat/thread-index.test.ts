import { describe, expect, it } from "vitest";
import type { Message } from "../../api/client";
import { MARKS, buildIndex, childrenOf, isGroup, plain, turnReader, turnsOf, type IndexNode, type Turn } from "./thread-index";

const now = new Date(2026, 11, 24, 18, 0);
const msg = (id: string, role: Message["role"], text: string, more: Partial<Message> = {}): Message => ({ id, role, text, streaming: false, created_at: now.toISOString(), ...more });
const reader = () => turnReader((m) => m.code === "question.answer" ? null : plain(m.text));
const hoursAgo = (hours: number[]): Turn[] => hours.sort((a, b) => b - a).map((h, i) => ({ id: `t${i}`, n: i + 1, anchor: `${i + 1}:0`, at: new Date(now.getTime() - h * 3_600_000), question: "q", answer: "a" }));
const labels = (nodes: IndexNode[]) => nodes.filter(isGroup).map((g) => g.label);

describe("turnReader", () => {
  it("takes the question and the last answer of each turn, as plain text", () => {
    const turns = reader()([msg("u1", "user", "¿Qué **tal**?"), msg("a1", "assistant", "Miro"), msg("a2", "assistant", "## Bien\n- Todo [listo](http://x)"), msg("u2", "user", "Sigue")]);
    expect(turns.map((t) => [t.question, t.answer])).toEqual([["¿Qué tal?", "Bien Todo listo"], ["Sigue", ""]]);
  });

  it("counts for the anchor the user messages it leaves out", () => {
    const turns = reader()([msg("u1", "user", "uno"), msg("u2", "user", "x", { code: "question.answer" }), msg("u3", "user", "tres")]);
    expect(turns.map((t) => [t.n, t.anchor])).toEqual([[1, "1:0"], [2, "3:0"]]);
  });

  it("returns the same list while an answer grows past what is shown", () => {
    const read = reader();
    const old = [msg("u1", "user", "uno"), msg("a1", "assistant", "vale"), msg("u2", "user", "dos")];
    const first = read([...old, msg("a2", "assistant", "palabra ".repeat(100))]);
    expect(read([...old, msg("a2", "assistant", "palabra ".repeat(101))])).toBe(first);
  });

  it("changes only the turn being answered", () => {
    const read = reader();
    const old = [msg("u1", "user", "uno"), msg("a1", "assistant", "vale"), msg("u2", "user", "dos")];
    const first = read(old);
    const next = read([...old, msg("a2", "assistant", "empiezo")]);
    expect(next[0]).toBe(first[0]);
    expect(next[1].answer).toBe("empiezo");
  });

  it("drops the turns a revert removes", () => {
    const read = reader();
    const u1 = msg("u1", "user", "uno");
    read([u1, msg("u2", "user", "dos")]);
    expect(read([u1]).map((t) => t.id)).toEqual(["u1"]);
  });
});

describe("buildIndex", () => {
  it("keeps every message on its own while they fit", () => {
    const turns = hoursAgo(Array.from({ length: MARKS }, (_, i) => i * 50));
    expect(buildIndex(turns, now)).toEqual(turns);
  });

  it.each([
    ["a single day", 1000, 17],
    ["a month", 1000, 24 * 30],
    ["five months", 1000, 24 * 150],
    ["twenty years", 3000, 24 * 365 * 20],
  ])("fits %s without losing or reordering messages", (_, count, span) => {
    const turns = hoursAgo(Array.from({ length: count }, (_, i) => (i * span) / count));
    const nodes = buildIndex(turns, now);
    expect(nodes.length).toBeLessThanOrEqual(MARKS);
    expect(nodes.flatMap(turnsOf)).toEqual(turns);
    expect(nodes.slice(-14).some(isGroup)).toBe(false);
  });

  it("names the days from the day it is given", () => {
    const turns = hoursAgo([...Array.from({ length: 200 }, (_, i) => 24 * (i / 10)), ...Array.from({ length: 14 }, () => 0)]);
    expect(labels(buildIndex(turns, now)).slice(-2)).toEqual(["Ayer", "Hoy"]);
    expect(labels(buildIndex(turns, new Date(2026, 11, 25))).at(-1)).toBe("Ayer");
  });
});

describe("childrenOf", () => {
  it("splits big groups down to single messages", () => {
    const turns = hoursAgo(Array.from({ length: 1000 }, (_, i) => i * 3.6));
    const leaves = (n: IndexNode): Turn[] => isGroup(n) ? childrenOf(n, now).flatMap(leaves) : [n];
    expect(buildIndex(turns, now).flatMap(leaves)).toEqual(turns);
  });
});
