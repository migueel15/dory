// @ts-nocheck -- runs with node:test; the project has no @types/node
import assert from "node:assert/strict";
import test from "node:test";
import { isAsk, openAsk } from "./ask.js";

const questionMsg = (id: string, status: string, answer?: string[]) => ({
  id,
  role: "question",
  text: "¿Qué color prefieres?",
  status,
  tool: {
    kind: "question",
    name: "ask_user",
    questions: [{ question: "¿Qué color prefieres?", options: [{ label: "Rojo" }, { label: "Azul" }], ...(answer ? { answer } : {}) }],
  },
});

const askToolMsg = (id: string, status: string, name = "mcp__dory__ask_user", tool = "ask_user") => ({
  id,
  role: "tool",
  text: "",
  status,
  tool: {
    kind: tool ? "mcp" : "other",
    server: tool ? "dory" : undefined,
    tool: tool || undefined,
    name,
    input: JSON.stringify({ questions: [{ question: "¿Qué color prefieres?", options: [{ label: "Rojo" }, { label: "Azul" }] }] }),
  },
});

test("isAsk recognizes ask_user across providers (Claude, Codex, OpenCode, ACP)", () => {
  assert.equal(isAsk(askToolMsg("1", "running", "mcp__dory__ask_user", "ask_user")), true);
  assert.equal(isAsk(askToolMsg("2", "running", "ask_user", "ask_user")), true);
  assert.equal(isAsk(askToolMsg("3", "running", "dory_ask_user", "")), true);
  assert.equal(isAsk(askToolMsg("4", "running", "dory:ask_user", "")), true);
  assert.equal(isAsk(askToolMsg("5", "running", "dory/ask_user", "")), true);
  assert.equal(isAsk(askToolMsg("6", "running", "read_file", "")), false);
});

test("openAsk does not reopen answered or cancelled role=question messages (Antigravity/ACP)", () => {
  assert.equal(openAsk([questionMsg("q1", "done", ["Rojo"])]), undefined);
  assert.equal(openAsk([questionMsg("q1", "done")]), undefined);
  assert.equal(openAsk([questionMsg("q1", "cancelled")]), undefined);
  assert.equal(openAsk([questionMsg("q1", "waiting", ["Rojo"])]), undefined);
});

test("openAsk keeps waiting or legacy role=question open until user replies", () => {
  const waiting = openAsk([questionMsg("q1", "waiting")]);
  assert.equal(waiting?.id, "q1");
  assert.equal(waiting?.questions[0]?.question, "¿Qué color prefieres?");

  const legacy = openAsk([questionMsg("q2", "")]);
  assert.equal(legacy?.id, "q2");

  assert.equal(openAsk([questionMsg("q1", "waiting"), { id: "u1", role: "user", text: "Rojo" }]), undefined);
});

test("openAsk closes tool ask_user when Manager.Ask already marked question done/cancelled", () => {
  // Race window: native request resolved and Manager.Ask saved role=question done,
  // while the harness has not yet marked the tool_use message as completed.
  assert.equal(openAsk([askToolMsg("t1", "running"), questionMsg("q1", "done", ["Rojo"])]), undefined);
  assert.equal(openAsk([askToolMsg("t1", "running"), questionMsg("q1", "cancelled")]), undefined);

  // Still open while both tool call is running and question is waiting.
  assert.equal(openAsk([askToolMsg("t1", "running"), questionMsg("q1", "waiting")])?.id, "t1");

  // Second question in the same thread works cleanly.
  assert.equal(
    openAsk([
      askToolMsg("t1", "completed"),
      questionMsg("q1", "done", ["Rojo"]),
      askToolMsg("t2", "running"),
      questionMsg("q2", "waiting"),
    ])?.id,
    "t2",
  );
});
