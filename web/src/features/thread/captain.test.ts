// @ts-nocheck -- runs with node:test; the project has no @types/node
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  canAssignToCaptain,
  canBeCaptain,
  captainAttention,
  captainPullSource,
  keepPullOrder,
  sortCaptainPulls,
  captainCardLine,
  captainCrewSummary,
  captainPillCount,
  captainPillLabel,
  filterCaptainMessages,
  groupCaptainCrew,
  isCaptain,
} from "./captain.js";

test("isCaptain checks captain_promoted_at", () => {
  assert.equal(isCaptain(null), false);
  assert.equal(isCaptain({ captain_promoted_at: null }), false);
  assert.equal(isCaptain({ captain_promoted_at: "2026-01-01T00:00:00Z" }), true);
});

test("canBeCaptain and canAssignToCaptain enforce eligibility rules", () => {
  const normal = { id: "1", archived_at: null, parent_id: null, side_of: null, captain_id: null, captain_promoted_at: null };
  const cap = { ...normal, id: "2", captain_promoted_at: "2026-01-01T00:00:00Z" };
  const crew = { ...normal, id: "3", captain_id: "2" };
  const sub = { ...normal, id: "4", parent_id: "1" };
  const side = { ...normal, id: "5", side_of: "1" };
  const archived = { ...normal, id: "6", archived_at: "2026-01-01T00:00:00Z" };

  assert.equal(canBeCaptain(normal), true);
  assert.equal(canBeCaptain(cap), false);
  assert.equal(canBeCaptain(crew), false);
  assert.equal(canBeCaptain(sub), false);
  assert.equal(canBeCaptain(side), false);
  assert.equal(canBeCaptain(archived), false);

  assert.equal(canAssignToCaptain(normal), true);
  assert.equal(canAssignToCaptain(crew), true);
  assert.equal(canAssignToCaptain(cap), false);
  assert.equal(canAssignToCaptain(sub), false);
  assert.equal(canAssignToCaptain(side), false);
  assert.equal(canAssignToCaptain(archived), false);
});

test("captainCrewSummary formats Spanish compact summary", () => {
  assert.equal(captainCrewSummary([]).line, "Sin tripulación");

  const oneIdle = [{ id: "1", status: "idle", archived_at: null }];
  assert.equal(captainCrewSummary(oneIdle).line, "1 hilo");

  const threeIdle = [
    { id: "1", status: "idle", archived_at: null },
    { id: "2", status: "idle", archived_at: null },
    { id: "3", status: "idle", archived_at: null },
  ];
  assert.equal(captainCrewSummary(threeIdle).line, "3 hilos");

  const mixed = [
    { id: "1", status: "waiting", archived_at: null },
    { id: "2", status: "working", archived_at: null },
    { id: "3", status: "working", archived_at: null },
    { id: "4", status: "idle", archived_at: "2026-01-01T00:00:00Z" },
  ];
  const s = captainCrewSummary(mixed);
  assert.equal(s.total, 3);
  assert.equal(s.needsYou, 1);
  assert.equal(s.working, 2);
  assert.equal(s.finished, 1);
  assert.equal(s.line, "1 te necesita · 2 en curso");
});

test("groupCaptainCrew groups and sorts by recency", () => {
  const crew = [
    { id: "idle-old", status: "idle", last_activity_at: "2026-01-01T01:00:00Z" },
    { id: "idle-new", status: "idle", last_activity_at: "2026-01-01T02:00:00Z" },
    { id: "work", status: "working", last_activity_at: "2026-01-01T01:00:00Z" },
    { id: "wait", status: "waiting", last_activity_at: "2026-01-01T01:00:00Z" },
    { id: "arch", status: "idle", archived_at: "2026-01-01T03:00:00Z", last_activity_at: "2026-01-01T01:00:00Z" },
  ];
  const g = groupCaptainCrew(crew);
  assert.deepEqual(g.needsYou.map((x) => x.id), ["wait"]);
  assert.deepEqual(g.working.map((x) => x.id), ["work"]);
  assert.deepEqual(g.idle.map((x) => x.id), ["idle-new", "idle-old"]);
  assert.deepEqual(g.finished.map((x) => x.id), ["arch"]);
});

test("filterCaptainMessages filters internal noise and keeps fallback assistant turns", () => {
  const msgs = [
    { id: "u1", role: "user", content: "Hola" },
    { id: "nudge", role: "user", code: "captain.unanswered_nudge", content: "nudge" },
    { id: "sub", role: "user", sender_thread_id: "child-1", content: "[Subagente]" },
    { id: "r1", run_id: "run-1", role: "reasoning", content: "pensando" },
    { id: "t1", run_id: "run-1", role: "tool", tool: { name: "read_file" } },
    { id: "a-internal", run_id: "run-1", role: "assistant", content: "borrador interno" },
    { id: "a-cap", run_id: "run-1", role: "assistant", code: "captain.message", content: "Respuesta limpia" },
    { id: "q1", run_id: "run-1", role: "tool", tool: { name: "ask_user" } },
    { id: "sys-ok", role: "system", code: "captain.promoted", content: "Ascendido" },
    { id: "sys-fail", role: "system", status: "failed", content: "Error real" },
    { id: "sys-noise", role: "system", code: "other", content: "ruido" },
    // Fallback turn without captain.message
    { id: "a-fallback", run_id: "run-2", role: "assistant", content: "Replay normal" },
  ];

  assert.equal(filterCaptainMessages(msgs, true).length, msgs.length);

  const clean = filterCaptainMessages(msgs, false);
  assert.deepEqual(
    clean.map((m) => m.id),
    ["u1", "a-cap", "q1", "sys-ok", "sys-fail", "a-fallback"],
  );
});

test("captainPillLabel keeps the most urgent part of the summary", () => {
  assert.equal(captainPillLabel({ line: "1 te necesita · 2 en curso" }), "1 te necesita");
  assert.equal(captainPillLabel({ line: "2 en curso" }), "2 en curso");
  assert.equal(captainPillLabel({ line: "Sin tripulación" }), "Sin tripulación");
});

test("captainPillCount keeps the number of the most urgent part", () => {
  assert.equal(captainPillCount({ needsYou: 1, working: 2, total: 5 }), "1");
  assert.equal(captainPillCount({ needsYou: 0, working: 2, total: 5 }), "2");
  assert.equal(captainPillCount({ needsYou: 0, working: 0, total: 5 }), "5");
  assert.equal(captainPillCount({ needsYou: 0, working: 0, total: 0 }), "");
});

test("settled threads are finished unless they work again", () => {
  const crew = [
    { id: "done", status: "idle", settled_at: "2026-01-01T00:00:00Z" },
    { id: "done-failed", status: "error", settled_at: "2026-01-01T00:00:00Z" },
    { id: "again", status: "working", settled_at: "2026-01-01T00:00:00Z" },
    { id: "rest", status: "idle" },
    { id: "ask", status: "idle", pending_questions: 1 },
  ];
  const g = groupCaptainCrew(crew);
  assert.deepEqual(g.finished.map((x) => x.id), ["done", "done-failed"]);
  assert.deepEqual(g.working.map((x) => x.id), ["again"]);
  assert.deepEqual(g.idle.map((x) => x.id), ["rest"]);
  assert.deepEqual(g.needsYou.map((x) => x.id), ["ask"]);
  assert.equal(captainCrewSummary([crew[0]]).line, "Sin hilos activos");
});

test("captainAttention spells out the request, the error or where to answer", () => {
  const waiting = { id: "a", status: "waiting" };
  const requests = [
    { thread_id: "a", request: { kind: "question", questions: [{ question: "¿Seguimos?" }] } },
    { thread_id: "a", request: { kind: "secret", questions: null, secret: { label: "Token" } } },
  ];
  assert.deepEqual(captainAttention(waiting, requests, []), { text: "¿Seguimos?", tone: "warning", more: 1 });
  assert.equal(captainAttention(waiting, requests.slice(1), []).text, "Token");
  assert.equal(captainAttention(waiting, [{ thread_id: "a", request: { kind: "permission", questions: null } }], []).text, "Pide permiso");
  assert.deepEqual(captainAttention({ id: "b", status: "error" }, requests, [{ thread_id: "b", text: "Sin cuota" }]), { text: "Sin cuota", tone: "danger", more: 0 });
  assert.equal(captainAttention({ id: "c", status: "waiting" }, requests, []).text, "Responde en el hilo");
});

test("sortCaptainPulls puts what asks for action first and closed last", () => {
  const pr = (number, extra) => ({ repo: "o/r", number, state: "open", ...extra });
  const sorted = sortCaptainPulls([
    pr(1, { state: "merged" }),
    pr(2, { state: "draft" }),
    pr(3, {}),
    pr(4, { ci_failed: 1 }),
    pr(5, { ci_pending: 1 }),
    pr(6, { state: "closed" }),
  ]);
  assert.deepEqual(sorted.map((x) => x.number), [4, 3, 5, 2, 1, 6]);
});

test("captainPullSource names the threads of a pull request", () => {
  const crew = [{ id: "a", title: "Backend" }];
  assert.equal(captainPullSource({ thread_ids: ["cap", "a", "gone"] }, crew, "cap"), "Capitán, Backend");
});

test("sortCaptainPulls reads the aggregate CI state without counts", () => {
  const pr = (number, ci) => ({ repo: "o/r", number, state: "open", ci });
  const sorted = sortCaptainPulls([pr(1, "PENDING"), pr(2, "SUCCESS"), pr(3, "FAILURE"), pr(4, "EXPECTED")]);
  assert.deepEqual(sorted.map((x) => x.number), [3, 2, 4, 1]);
  assert.equal(captainPullSource({ thread_ids: ["a"] }, [{ id: "a", title: "" }], "cap"), "Hilo sin título");
});

test("keepPullOrder leaves known pull requests in place and adds new ones last", () => {
  const pr = (number) => ({ repo: "o/r", number, state: "open" });
  assert.deepEqual(keepPullOrder(["o/r#2", "o/r#1"], [pr(3), pr(1), pr(2)]).map((x) => x.number), [2, 1, 3]);
});

test("captainCardLine says what the captain asks, then its message, its crew or its state", () => {
  const t = { status: "idle" };
  const counts = { total: 3, working: 1, needsYou: 0 };

  assert.deepEqual(captainCardLine({ status: "waiting", captain_status: "Revisando" }, "attention-waiting", counts), { text: "Te necesita", tone: "warning" });
  assert.deepEqual(captainCardLine({ status: "error" }, "attention-error"), { text: "Error", tone: "danger" });
  assert.deepEqual(captainCardLine({ ...t, captain_status: "Revisando" }, "attention-waiting", counts), { text: "Revisando", tone: "warning" });
  assert.deepEqual(captainCardLine(t, "waiting-subagents", counts), { text: "1 en curso", tone: "info" });
  assert.deepEqual(captainCardLine({ ...t, unread: true }, "idle"), { text: "Terminado", tone: "success" });
  assert.deepEqual(captainCardLine(t, "idle"), { text: "Capitán", tone: "muted" });
  assert.deepEqual(captainCardLine(t, "working", counts, true), { text: "Sin conexión", tone: "muted" });
});
