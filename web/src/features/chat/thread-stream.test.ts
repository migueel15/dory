import { describe, expect, test, vi } from "vitest";
import type { Message, ThreadView } from "../../api/types.gen";
import { reduceDeltaWithGap, type ThreadEvent } from "../../api/thread-reducer";
import { layout } from "./steps";

// layout only reads these modules to classify and draw rows; loading them needs a browser.
vi.mock("../../components/markdown", () => ({ Md: () => null }));
vi.mock("../../lib/store", () => ({ events: {} }));
vi.mock("../thread/side-panel", () => ({ showPanelTab: () => {} }));
vi.mock("./question-card", () => ({ QuestionCard: () => null, NativeQuestionCard: () => null }));
vi.mock("./tool-card", () => ({ GroupCard: () => null, TodoCard: () => null, ToolCard: () => null, askQuestions: () => [], isAsk: () => false }));
vi.mock("./artifact-card", () => ({ turnArtifacts: () => [] }));
vi.mock("./html-card", () => ({ htmlRef: () => undefined }));
vi.mock("./image-card", () => ({ imageRef: () => undefined }));

const TURNS = 500;
const CHUNKS = 200;
const chunk = "hola ";
const liveId = `a${TURNS - 1}`;

function thread(): ThreadView {
  const messages: Message[] = [];
  for (let t = 0; t < TURNS; t++) {
    const msg = (id: string, role: string, text: string) =>
      ({ id, role, text, run_id: `r${t}`, thread_id: "t1", created_at: "2026-01-01T00:00:00Z" }) as Message;
    messages.push(msg(`u${t}`, "user", "pregunta"), msg(`th${t}`, "reasoning", "pienso"));
    messages.push(msg(`a${t}`, "assistant", t === TURNS - 1 ? "" : "respuesta"));
  }
  return { id: "t1", seq: 1, messages, queue: [] } as unknown as ThreadView;
}

// delta is the i-th fragment (from 1); end is the whole text's length after it.
const delta = (i: number): ThreadEvent => ({
  thread_id: "t1",
  type: "item.delta",
  payload: { id: liveId, role: "assistant", text: chunk, end: i * chunk.length },
});
const liveText = (v: ThreadView) => v.messages.find((m) => m.id === liveId)!.text;

describe("streaming into a long thread", () => {
  test("finished turns keep their messages and rows", () => {
    let v = thread();
    const messages = v.messages;
    const rows = layout(v.messages, true);
    // The live turn starts with its user message; everything before is finished.
    const done = rows.findIndex((r) => r.id === `u${TURNS - 1}`);
    expect(done).toBeGreaterThan(0);

    for (let i = 1; i <= CHUNKS; i++) v = reduceDeltaWithGap(v, delta(i)).view;
    const next = layout(v.messages, true);

    expect(liveText(v)).toBe(chunk.repeat(CHUNKS));
    expect(v.messages.length).toBe(messages.length);
    expect(v.messages.slice(0, -1).every((m, i) => m === messages[i])).toBe(true);
    expect(next.slice(0, done).every((r, i) => r === rows[i])).toBe(true);
  });

  test("a finished turn whose message changes is laid out again", () => {
    const v = thread();
    const rows = layout(v.messages, true);
    const messages = v.messages.map((m) => (m.id === "a0" ? { ...m, text: "corregida" } : m));
    const next = layout(messages, true);

    expect(next.find((r) => r.id === "a0")).toMatchObject({ text: "corregida" });
    expect(next.find((r) => r.id === "a1")).toBe(rows.find((r) => r.id === "a1"));
  });

  test("reconnecting neither loses nor duplicates text", () => {
    let v = thread();
    const apply = (i: number) => {
      const result = reduceDeltaWithGap(v, delta(i));
      v = result.view;
      return result.gap;
    };
    for (let i = 1; i <= 50; i++) apply(i);

    // Fragments sent again after reconnecting are skipped.
    const before = v;
    for (let i = 40; i <= 50; i++) expect(apply(i)).toBe(false);
    expect(v).toBe(before);

    // A lost fragment is reported as a gap and nothing is appended.
    expect(apply(52)).toBe(true);
    expect(v).toBe(before);

    // The node sends the whole text on reconnecting, then carries on.
    v = reduceDeltaWithGap(v, {
      thread_id: "t1",
      type: "item.delta",
      payload: { id: liveId, role: "assistant", text: chunk.repeat(52), replace: true },
    }).view;
    for (let i = 52; i <= 60; i++) apply(i);
    expect(liveText(v)).toBe(chunk.repeat(60));
  });
});
