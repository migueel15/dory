// @ts-nocheck -- runs with node:test; the project has no @types/node
import assert from "node:assert/strict";
import test from "node:test";
import { arrivedGroup, boxAnswers, currentGroup, joinDrafts, pendingGroups, questionsKey, sameAsyncQuestions, stepAnswer } from "./question-stack.js";

const request = (id, at, question = "¿Color?") => ({ id, kind: "question", questions: [{ question }], created_at: at });
const asyncMsg = (id, at, state = "open") => ({
  id, role: "async-question", text: "", created_at: at, params: { request_id: id, state },
  tool: { kind: "question", name: "ask_user_async", questions: [{ question: "¿Nombre?" }] },
});
const askCall = (id, question) => ({
  id, role: "tool", text: "", status: "running", created_at: "2026-01-01T00:00:00Z",
  tool: { kind: "mcp", server: "dory", tool: "ask_user", name: "ask_user", input: JSON.stringify({ questions: [{ question }] }) },
});
const ids = (groups) => groups.map((g) => g.id);

test("blocking and asynchronous questions share one stack, oldest first", () => {
  const groups = pendingGroups(
    [request("r2", "2026-01-01T00:00:03Z"), request("r1", "2026-01-01T00:00:01.5Z"), { id: "s", kind: "secret", questions: [], created_at: "" }],
    [asyncMsg("a1", "2026-01-01T00:00:01.25Z"), asyncMsg("a2", "2026-01-01T00:00:04Z", "failed"), asyncMsg("a3", "2026-01-01T00:00:05Z", "queued")],
  );
  assert.deepEqual(ids(groups), ["a1", "r1", "r2", "a2"]);
  assert.deepEqual(groups.map((g) => g.kind), ["async", "request", "request", "async"]);
  assert.equal(groups[3].failed, true);
});

test("an older ask_user is answered by message, but not once its request was", () => {
  const call = askCall("t1", "¿Color?");
  assert.deepEqual(pendingGroups(null, [call]).map((g) => [g.id, g.kind]), [["t1", "message"]]);
  assert.deepEqual(ids(pendingGroups([request("r1", "")], [call])), ["r1"]);
  assert.deepEqual(pendingGroups([], [call], new Set([questionsKey([{ question: "¿Color?" }])])), []);
});

test("a new question never takes the place of the one on screen", () => {
  const before = pendingGroups([], [asyncMsg("a1", "2026-01-01T00:00:01Z")]);
  const after = pendingGroups([request("r1", "2026-01-01T00:00:02Z")], [asyncMsg("a1", "2026-01-01T00:00:01Z")]);
  assert.equal(currentGroup(before, "", null).id, "a1");
  assert.equal(currentGroup(after, "a1", null).id, "a1");
  assert.equal(currentGroup(after, "a1", ["a1"]).id, "r1");
  assert.equal(currentGroup(after, "a1", ["a1", "r1"]).id, "a1");
  assert.equal(currentGroup(after, "gone", null).id, "r1");
  assert.equal(currentGroup([], "a1", null), undefined);
});

test("a written answer goes with the choice, as one or as several", () => {
  const one = { question: "¿Color?" }, many = { question: "¿Cuáles?", multi_select: true };
  assert.deepEqual(stepAnswer(one, [], " Verde ", false), ["Verde"]);
  assert.deepEqual(stepAnswer(one, ["Rojo"], " más claro ", false), ["Rojo\nmás claro"]);
  assert.deepEqual(stepAnswer(many, ["Rojo"], "Verde", false), ["Rojo", "Verde"]);
  assert.deepEqual(stepAnswer(one, ["Rojo"], "", true), ["Rojo"]);
  assert.deepEqual(stepAnswer(one, [], "", true), ["(ver adjuntos)"]);
  assert.deepEqual(stepAnswer(one, [], " ", false), []);
});

test("only a change in the asynchronous questions redraws the composer", () => {
  const a = asyncMsg("a1", "");
  assert.equal(sameAsyncQuestions([a], [a, { id: "m", role: "assistant", text: "hola" }]), true);
  assert.equal(sameAsyncQuestions([a], [{ ...a }]), false);
  assert.equal(sameAsyncQuestions([a], [a, asyncMsg("a2", "")]), false);
});

test("the box answers unless a message was started or the chat was chosen", () => {
  const at = (o) => boxAnswers({ chat: false, started: false, held: false, ...o });
  assert.equal(at({}), true);
  assert.equal(at({ held: true }), false);
  assert.equal(at({ held: true, started: true }), true);
  assert.equal(at({ chat: true }), false);
  assert.equal(at({ chat: true, started: true }), false);
});

test("choosing the chat lasts until another question arrives", () => {
  const groups = pendingGroups([request("r1", "2026-01-01T00:00:02Z")], [asyncMsg("a1", "2026-01-01T00:00:01Z")]);
  assert.equal(arrivedGroup(groups, null), undefined);
  assert.equal(arrivedGroup(groups, ["a1", "r1"]), undefined);
  assert.equal(arrivedGroup(groups, ["a1"]).id, "r1");
});

test("moving a draft keeps what the other box had", () => {
  const draft = (text, files = []) => ({ text, tokens: text ? { [text]: 1 } : {}, files });
  assert.deepEqual(joinDrafts(draft(""), draft("hola", ["f"])), { text: "hola", tokens: { hola: 1 }, files: ["f"] });
  assert.deepEqual(joinDrafts(draft("a", ["f"]), draft("b", ["g"])), { text: "a\n\nb", tokens: { a: 1, b: 1 }, files: ["f", "g"] });
});
