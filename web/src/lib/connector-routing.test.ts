// @ts-nocheck -- node:test without @types/node
import { test } from "node:test";
import assert from "node:assert/strict";
import { authFinished, isLocal, routeViaOwner } from "./connector-routing.js";

test("loopback listeners always use their owning node, including public MCPs", () => {
  for (const host of ["127.0.0.1", "127.0.0.2", "localhost", "app.localhost", "[::1]", "[::ffff:127.0.0.1]"]) {
    const c = { url: `http://${host}:3845/desktop/mcp`, owner_node: "a", auth: "none", local_auth: true };
    assert.equal(routeViaOwner(c, "b"), true);
    assert.equal(routeViaOwner(c, "a"), false);
  }
  assert.equal(isLocal("https://127.example.org/mcp"), false);
});

test("cloud sessions prefer local credentials", () => {
  const c = { url: "https://cloud.example/mcp", owner_node: "a", auth: "oauth", local_auth: false };
  assert.equal(routeViaOwner(c, "b"), true);
  assert.equal(routeViaOwner({ ...c, local_auth: true }, "b"), false);
  assert.equal(routeViaOwner({ ...c, auth: "none" }, "b"), false);
});

test("closing the OAuth window stops waiting without a timeout", () => {
  const flow = { win: { closed: false }, until: 100 };
  assert.equal(authFinished(flow, undefined, 1), false);
  assert.equal(authFinished(flow, undefined, 100), true);
  flow.win.closed = true;
  assert.equal(authFinished(flow, undefined, 2), true);
});
