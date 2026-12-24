// Run with: node --test internal/relay/worker/worker.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { createHash, createHmac, webcrypto } from "node:crypto";
import { DatabaseSync } from "node:sqlite";

import worker, { Relay } from "./worker.js";

const subtle = webcrypto.subtle;
const enc = new TextEncoder();
const ADMIN = "admin-token";
const sha = (text) => createHash("sha256").update(text).digest("hex");
const sign = (secret, data) => `sha256=${createHmac("sha256", secret).update(data).digest("hex")}`;

// Node refuses status 101, which the runtime uses for WebSocket upgrades.
const NativeResponse = globalThis.Response;
globalThis.Response = class extends NativeResponse {
  constructor(body, init = {}) {
    if (init.status !== 101) return super(body, init);
    super(body, { ...init, status: 200 });
    Object.defineProperty(this, "status", { value: 101 });
    this.webSocket = init.webSocket;
  }
};

class FakeSocket {
  readyState = 1;
  sent = [];
  send(message) {
    this.sent.push(JSON.parse(message));
  }
  close(code) {
    this.readyState = 3;
    this.code = code;
  }
}
globalThis.WebSocketPair = class {
  constructor() {
    this[0] = new FakeSocket();
    this[1] = new FakeSocket();
  }
};

// Minimal Durable Object context over node:sqlite.
function fakeContext() {
  const db = new DatabaseSync(":memory:");
  const sockets = [];
  let alarm = null;
  return {
    db,
    sockets,
    storage: {
      sql: {
        exec(query, ...params) {
          const bound = params.map((p) => (p instanceof ArrayBuffer ? new Uint8Array(p) : p));
          const rows = db.prepare(query).all(...bound);
          return { toArray: () => rows };
        },
      },
      transactionSync(fn) {
        db.exec("BEGIN");
        try {
          const result = fn();
          db.exec("COMMIT");
          return result;
        } catch (err) {
          db.exec("ROLLBACK");
          throw err;
        }
      },
      getAlarm: async () => alarm,
      setAlarm: async (at) => {
        alarm = at;
      },
    },
    waitUntil() {},
    acceptWebSocket(ws, tags) {
      sockets.push({ ws, tags });
    },
    getWebSockets(tag) {
      return sockets.filter((s) => s.ws.readyState === 1 && s.tags.includes(tag)).map((s) => s.ws);
    },
  };
}

async function newNode(id) {
  const pair = await subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  const raw = await subtle.exportKey("raw", pair.publicKey);
  const token = `token-${id}`;
  return { id, token, privateKey: pair.privateKey, public_key: Buffer.from(raw).toString("base64"), token_hash: sha(token) };
}

async function setup(limits = {}) {
  const ctx = fakeContext();
  const env = { ADMIN_HASH: sha(ADMIN), VERSION: "1" };
  const object = new Relay(ctx, env);
  env.RELAY = { idFromName: (name) => name, get: () => object };
  const call = (path, init = {}) => worker.fetch(new Request(`https://relay.test${path}`, init), env);
  const nodes = [await newNode("alpha"), await newNode("beta")];
  const webhooks = [
    { id: "gh", kind: "github", secrets: [{ value: "s1" }], enabled: true },
    { id: "br", kind: "bearer", secrets: [{ value: "s2" }], enabled: true },
    { id: "hm", kind: "hmac", secrets: [{ value: "s3" }], enabled: true },
  ];
  const configure = async (list = nodes) => {
    const res = await call("/admin/config", {
      method: "PUT",
      headers: { authorization: `Bearer ${ADMIN}` },
      body: JSON.stringify({
        nodes: list.map(({ id, public_key, token_hash }) => ({ id, public_key, token_hash })),
        webhooks,
        owner_node: "alpha",
        limits,
      }),
    });
    assert.equal(res.status, 200);
  };
  await configure();

  const as = (node) => ({ authorization: `Bearer ${node.token}`, "x-dory-node": node.id });
  return {
    ctx,
    object,
    call,
    configure,
    alpha: nodes[0],
    beta: nodes[1],
    github: (body, delivery = "d1", secret = "s1", extra = {}) =>
      call("/h/gh", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-github-event": "push",
          "x-github-delivery": delivery,
          "x-hub-signature-256": sign(secret, body),
          ...extra,
        },
        body,
      }),
    events: async (node) => (await call("/node/events", { headers: as(node) })).json(),
    ack: (node, ids) => call("/node/ack", { method: "POST", headers: as(node), body: JSON.stringify({ ids }) }),
    interests: (node, list) =>
      call("/node/interests", { method: "PUT", headers: as(node), body: JSON.stringify({ webhooks: list }) }),
    connect: (node) => call("/node/connect", { headers: { ...as(node), upgrade: "websocket" } }),
    status: async () => (await call("/admin/status", { headers: { authorization: `Bearer ${ADMIN}` } })).json(),
  };
}

async function decrypt(node, envelope) {
  const b = (text) => Buffer.from(text, "base64");
  const epk = await subtle.importKey("raw", b(envelope.key.epk), { name: "ECDH", namedCurve: "P-256" }, false, []);
  const shared = await subtle.deriveBits({ name: "ECDH", public: epk }, node.privateKey, 256);
  const material = await subtle.importKey("raw", shared, "HKDF", false, ["deriveKey"]);
  const wrapping = await subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: enc.encode(envelope.id), info: enc.encode(`dory-relay-wrap-v1|${node.id}`) },
    material,
    { name: "AES-GCM", length: 256 },
    false,
    ["decrypt"],
  );
  const raw = await subtle.decrypt({ name: "AES-GCM", iv: b(envelope.key.iv) }, wrapping, b(envelope.key.wrapped));
  const key = await subtle.importKey("raw", raw, "AES-GCM", false, ["decrypt"]);
  const plain = await subtle.decrypt(
    { name: "AES-GCM", iv: b(envelope.iv), additionalData: enc.encode(`dory-relay-v1|${envelope.id}|${envelope.webhook_id}`) },
    key,
    b(envelope.ciphertext),
  );
  return JSON.parse(new TextDecoder().decode(plain));
}

test("routes and health", async () => {
  const r = await setup();
  assert.deepEqual(await (await r.call("/health")).json(), { ok: true, protocol: 1, version: "1" });
  assert.equal((await r.call("/nope")).status, 404);
  assert.equal((await r.call("/health", { method: "POST" })).status, 405);
  assert.equal((await r.call("/h/gh")).status, 405);
  assert.equal((await r.call("/admin/status")).status, 401);
});

test("invalid signature and unknown webhook", async () => {
  const r = await setup();
  assert.equal((await r.github("{}", "d1", "wrong")).status, 401);
  assert.equal((await r.call("/h/missing", { method: "POST", body: "x" })).status, 404);
  const status = await r.status();
  assert.equal(status.pending, 0);
  assert.equal(status.history.length, 1);
  assert.equal(status.history[0].reason, "signature");
});

test("replay is not queued again", async () => {
  const r = await setup();
  const first = await r.github("{}");
  assert.equal(first.status, 202);
  const again = await r.github("{}");
  assert.equal(again.status, 200);
  assert.deepEqual(await again.json(), { ...(await first.json()), duplicate: true });
  assert.equal((await r.status()).pending, 1);
});

test("hmac cannot be replayed with another idempotency key", async () => {
  const r = await setup();
  const ts = String(Math.floor(Date.now() / 1000));
  const post = (idem, at = ts) =>
    r.call("/h/hm", {
      method: "POST",
      headers: { "x-dory-timestamp": at, "x-dory-signature": sign("s3", `${at}.body`), "idempotency-key": idem },
      body: "body",
    });
  assert.equal((await post("a")).status, 202);
  assert.equal((await post("b")).status, 200);
  assert.equal((await post("c", String(Number(ts) - 3600))).status, 401);
});

test("size, rate and queue limits", async () => {
  const small = await setup({ max_bytes: 8 });
  assert.equal((await small.github("x".repeat(9))).status, 413);

  const slow = await setup({ rate_per_minute: 1 });
  assert.equal((await slow.github("{}", "a")).status, 202);
  assert.equal((await slow.github("{}", "b")).status, 429);
  assert.equal((await slow.github("{}", "c")).status, 429);
  assert.equal((await slow.status()).webhooks[0].rejected, 2);

  const full = await setup({ pending_per_webhook: 1 });
  assert.equal((await full.github("{}", "a")).status, 202);
  assert.equal((await full.github("{}", "b")).status, 429);
  assert.equal((await full.status()).webhooks[0].overflowed, 1);
});

test("expiry drops the ciphertext", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const r = await setup({ retention_hours: 1 });
  await r.github("{}");
  t.mock.timers.tick(2 * 3600_000);
  assert.equal((await r.events(r.alpha)).events.length, 0);
  await r.object.alarm();
  const status = await r.status();
  assert.equal(status.history[0].status, "expired");
  assert.equal(status.webhooks[0].expired, 1);
  assert.equal(r.ctx.db.prepare("SELECT ciphertext FROM events").get().ciphertext, null);
});

test("two nodes receive, decrypt and acknowledge their own copy", async () => {
  const r = await setup();
  await r.interests(r.alpha, ["gh"]);
  await r.interests(r.beta, ["gh"]);
  const { id } = await (await r.github('{"a":1}')).json();
  for (const node of [r.alpha, r.beta]) {
    const { events } = await r.events(node);
    const content = await decrypt(node, events[0]);
    assert.equal(Buffer.from(content.body_b64, "base64").toString(), '{"a":1}');
    assert.equal(content.headers["x-github-event"], "push");
  }
  await r.ack(r.alpha, [id]);
  await r.ack(r.alpha, [id]);
  assert.equal((await r.events(r.alpha)).events.length, 0);
  assert.equal((await r.events(r.beta)).events.length, 1);
  await r.ack(r.beta, [id]);
  assert.equal((await r.status()).history[0].status, "delivered");
});

test("a node cannot acknowledge an event of another", async () => {
  const r = await setup();
  const { id } = await (await r.github("{}")).json();
  await r.ack(r.beta, [id]);
  assert.equal((await r.events(r.alpha)).events.length, 1);
});

test("bearer secret is never stored", async () => {
  const r = await setup();
  const res = await r.call("/h/br", { method: "POST", headers: { authorization: "Bearer s2" }, body: "hi" });
  assert.equal(res.status, 202);
  const { events } = await r.events(r.alpha);
  const content = await decrypt(r.alpha, events[0]);
  assert.equal(content.headers.authorization, undefined);
  assert.equal(content.headers["x-dory-bearer-sha256"], sha("s2"));
});

test("revocation closes the socket and moves events to the owner", async () => {
  const r = await setup();
  await r.interests(r.beta, ["gh"]);
  const socket = (await r.connect(r.beta)).status === 101 && r.ctx.sockets[0].ws;
  await r.github("{}");
  await r.configure([r.alpha]);
  assert.equal(socket.code, 4001);
  assert.equal((await r.call("/node/events", { headers: { authorization: `Bearer ${r.beta.token}`, "x-dory-node": "beta" } })).status, 401);
  const { events } = await r.events(r.alpha);
  assert.equal(events.length, 1);
  await decrypt(r.alpha, events[0]);
});

test("reconnection is told about pending events", async () => {
  const r = await setup();
  await r.interests(r.beta, ["gh"]);
  await r.github("{}");
  await r.connect(r.beta);
  assert.deepEqual(r.ctx.sockets[0].ws.sent, [{ type: "events" }]);
  assert.equal((await r.events(r.beta)).events.length, 1);
});

test("test deliveries are marked", async () => {
  const r = await setup();
  await r.github("{}", "t1", "s1", { "x-dory-test": "1" });
  assert.equal((await r.status()).history[0].test, true);
});
