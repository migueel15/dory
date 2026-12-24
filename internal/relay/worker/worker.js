// Dory personal relay (ADR-069): receives webhooks, keeps them encrypted and
// hands them to the nodes of one mesh. Single ES module, no dependencies.

const PROTOCOL = 1;
const DEFAULT_LIMITS = {
  retention_hours: 24,
  pending_per_webhook: 100,
  pending_total: 1000,
  max_bytes: 1 << 20,
  rate_per_minute: 120,
  history_days: 7,
};
const MAX_LIMITS = {
  retention_hours: 24 * 30,
  pending_per_webhook: 10000,
  pending_total: 10000,
  max_bytes: 5 << 18, // 1.25 MiB, so the ciphertext fits in a 2 MB SQLite row
  rate_per_minute: 10000,
  history_days: 90,
};
const SAVED_HEADERS = [
  "content-type",
  "x-github-event",
  "x-github-delivery",
  "x-hub-signature-256",
  "x-github-hook-id",
  "x-dory-timestamp",
  "x-dory-signature",
  "x-dory-event",
  "x-dory-test",
  "idempotency-key",
];
const MAX_HEADER = 1024;
const MAX_REJECTIONS = 200; // rejection rows kept per webhook
const HISTORY_PAGE = 200;
const RESPONSE_BYTES = 8 << 20;
const ADMIN_BYTES = 1 << 20;
const NODE_BYTES = 64 << 10;
const SKEW_SECONDS = 300;
const HOUR = 3600_000;
const DAY = 24 * HOUR;
const NAME = /^[A-Za-z0-9_.:-]{1,128}$/;
const HEX64 = /^[0-9a-f]{64}$/;

const ROUTES = {
  "/admin/config": "PUT",
  "/admin/status": "GET",
  "/node/connect": "GET",
  "/node/events": "GET",
  "/node/ack": "POST",
  "/node/interests": "PUT",
  "/node/status": "GET",
};

const enc = new TextEncoder();

function json(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });
}

const fail = (status, error) => json(status, { error });

export default {
  async fetch(request, env) {
    try {
      const { pathname } = new URL(request.url);
      if (pathname === "/health") {
        if (request.method !== "GET") return fail(405, "method_not_allowed");
        return json(200, { ok: true, protocol: PROTOCOL, version: env.VERSION });
      }
      const method = /^\/h\/[^/]+$/.test(pathname) ? "POST" : Object.hasOwn(ROUTES, pathname) ? ROUTES[pathname] : null;
      if (!method) return fail(404, "not_found");
      if (request.method !== method) return fail(405, "method_not_allowed");
      return await env.RELAY.get(env.RELAY.idFromName("relay")).fetch(request);
    } catch {
      return fail(503, "unavailable");
    }
  },
};

function hex(buffer) {
  return Array.from(new Uint8Array(buffer), (b) => b.toString(16).padStart(2, "0")).join("");
}

function base64(buffer) {
  const bytes = new Uint8Array(buffer);
  let out = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    out += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(out);
}

const unbase64 = (text) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

async function sha256(text) {
  return hex(await crypto.subtle.digest("SHA-256", enc.encode(text)));
}

async function hmacHex(secret, data) {
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return hex(await crypto.subtle.sign("HMAC", key, data));
}

// Constant time for strings of the same length; the length is not secret.
function equal(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function bearer(request) {
  const match = /^Bearer ([^\s]+)$/i.exec(request.headers.get("authorization") ?? "");
  return match ? match[1] : null;
}

// Reads at most max bytes, whatever Content-Length says.
async function readBody(request, max) {
  if (!request.body) return { body: new Uint8Array(0), size: 0 };
  const reader = request.body.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => {});
      return { body: null, size };
    }
    chunks.push(value);
  }
  const body = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { body, size };
}

async function readJSON(request, max) {
  const { body } = await readBody(request, max);
  if (!body) return { error: fail(413, "too_large") };
  try {
    const value = JSON.parse(new TextDecoder().decode(body));
    if (value && typeof value === "object") return { value };
  } catch {
    // answered below
  }
  return { error: fail(400, "invalid_json") };
}

const importPublicKey = (b64) =>
  crypto.subtle.importKey("raw", unbase64(b64), { name: "ECDH", namedCurve: "P-256" }, false, []);

// Wraps the event key for one node: ephemeral ECDH, HKDF-SHA256 and AES-GCM.
async function wrapKey(rawKey, node, eventID) {
  const publicKey = await importPublicKey(node.public_key);
  const ephemeral = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  const shared = await crypto.subtle.deriveBits({ name: "ECDH", public: publicKey }, ephemeral.privateKey, 256);
  const material = await crypto.subtle.importKey("raw", shared, "HKDF", false, ["deriveKey"]);
  const wrapping = await crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: enc.encode(eventID), info: enc.encode(`dory-relay-wrap-v1|${node.id}`) },
    material,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt"],
  );
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const wrapped = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, wrapping, rawKey);
  const epk = await crypto.subtle.exportKey("raw", ephemeral.publicKey);
  return { node: node.id, epk: base64(epk), iv: base64(iv), wrapped: base64(wrapped) };
}

function parseExpiry(value) {
  if (value === undefined || value === null || value === "") return null;
  const ms = typeof value === "number" ? value * 1000 : Date.parse(value);
  if (!Number.isFinite(ms)) throw new Error("expiry");
  return ms;
}

// Validates a full configuration; throws on anything malformed.
async function parseConfig(input) {
  const check = (ok) => {
    if (!ok) throw new Error("config");
  };
  check(Array.isArray(input.nodes) && Array.isArray(input.webhooks));
  const nodes = [];
  for (const n of input.nodes) {
    check(NAME.test(n.id) && HEX64.test(n.token_hash) && typeof n.public_key === "string");
    check(!nodes.some((other) => other.id === n.id));
    await importPublicKey(n.public_key);
    nodes.push({ id: n.id, public_key: n.public_key, token_hash: n.token_hash });
  }
  check(nodes.some((n) => n.id === input.owner_node));
  const webhooks = [];
  for (const w of input.webhooks) {
    // "generic" is Dory's name for bearer and hmac webhooks; "auth" tells them apart.
    const kind = w.kind === "generic" ? w.auth : w.kind;
    check(NAME.test(w.id) && ["github", "bearer", "hmac"].includes(kind) && Array.isArray(w.secrets));
    check(!webhooks.some((other) => other.id === w.id));
    const secrets = w.secrets.map((s) => {
      check(typeof s.value === "string" && s.value.length > 0);
      return { value: s.value, expires_at: parseExpiry(s.expires_at) };
    });
    webhooks.push({ id: w.id, kind, secrets, enabled: w.enabled === true });
  }
  const limits = {};
  for (const [name, fallback] of Object.entries(DEFAULT_LIMITS)) {
    const value = input.limits?.[name];
    limits[name] = Number.isInteger(value) && value > 0 ? Math.min(value, MAX_LIMITS[name]) : fallback;
  }
  return { nodes, webhooks, owner_node: input.owner_node, limits };
}

// Returns the dedupe keys of an authentic delivery, or null.
async function verify(webhook, headers, body, presented, now) {
  const secrets = webhook.secrets.filter((s) => s.expires_at === null || s.expires_at > now);
  const saved = {};
  let valid = false;
  const keys = [];
  if (webhook.kind === "bearer") {
    if (presented === null) return null;
    const digest = await sha256(presented);
    for (const s of secrets) valid = equal(digest, await sha256(s.value)) || valid;
    saved["x-dory-bearer-sha256"] = digest;
    const idem = headers.get("idempotency-key");
    if (idem) keys.push(`idem:${idem}`);
  } else if (webhook.kind === "github") {
    const signature = headers.get("x-hub-signature-256") ?? "";
    for (const s of secrets) valid = equal(signature, `sha256=${await hmacHex(s.value, body)}`) || valid;
    const delivery = headers.get("x-github-delivery");
    if (!delivery || delivery.length > MAX_HEADER) return null;
    keys.push(`delivery:${delivery}`);
  } else {
    const timestamp = headers.get("x-dory-timestamp") ?? "";
    if (!/^\d{1,12}$/.test(timestamp) || Math.abs(now / 1000 - Number(timestamp)) > SKEW_SECONDS) return null;
    const prefix = enc.encode(`${timestamp}.`);
    const signed = new Uint8Array(prefix.length + body.length);
    signed.set(prefix);
    signed.set(body, prefix.length);
    const signature = headers.get("x-dory-signature") ?? "";
    for (const s of secrets) valid = equal(signature, `sha256=${await hmacHex(s.value, signed)}`) || valid;
    // The idempotency key is not signed, so the signature is remembered too.
    keys.push(`signature:${signature}`);
    const idem = headers.get("idempotency-key");
    if (idem) keys.push(`idem:${idem}`);
  }
  if (!valid) return null;
  return { saved, keys: await Promise.all(keys.map(sha256)) };
}

const SCHEMA = [
  "CREATE TABLE IF NOT EXISTS config (id INTEGER PRIMARY KEY, data TEXT NOT NULL)",
  `CREATE TABLE IF NOT EXISTS events (
    seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, webhook_id TEXT NOT NULL,
    event TEXT NOT NULL, status TEXT NOT NULL, reason TEXT NOT NULL, size INTEGER NOT NULL,
    test INTEGER NOT NULL, received_at INTEGER NOT NULL, expires_at INTEGER NOT NULL,
    ciphertext BLOB, iv TEXT)`,
  "CREATE INDEX IF NOT EXISTS events_status ON events (status, webhook_id, expires_at)",
  // state: 0 spare key (owner), 1 pending, 2 acknowledged
  `CREATE TABLE IF NOT EXISTS recipients (
    event_id TEXT NOT NULL, node_id TEXT NOT NULL, state INTEGER NOT NULL,
    epk TEXT NOT NULL, iv TEXT NOT NULL, wrapped TEXT NOT NULL, PRIMARY KEY (event_id, node_id))`,
  "CREATE INDEX IF NOT EXISTS recipients_node ON recipients (node_id, state)",
  "CREATE TABLE IF NOT EXISTS interests (node_id TEXT NOT NULL, webhook_id TEXT NOT NULL, PRIMARY KEY (node_id, webhook_id))",
  `CREATE TABLE IF NOT EXISTS seen (
    webhook_id TEXT NOT NULL, key TEXT NOT NULL, event_id TEXT NOT NULL, expires_at INTEGER NOT NULL,
    PRIMARY KEY (webhook_id, key))`,
  "CREATE INDEX IF NOT EXISTS seen_expiry ON seen (expires_at)",
  `CREATE TABLE IF NOT EXISTS counters (
    webhook_id TEXT PRIMARY KEY, received INTEGER NOT NULL DEFAULT 0, rejected INTEGER NOT NULL DEFAULT 0,
    expired INTEGER NOT NULL DEFAULT 0, overflowed INTEGER NOT NULL DEFAULT 0, last_event_at INTEGER)`,
];

export class Relay {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
    this.sql = ctx.storage.sql;
    for (const statement of SCHEMA) this.sql.exec(statement);
    const stored = this.all("SELECT data FROM config WHERE id = 1")[0];
    this.config = stored ? JSON.parse(stored.data) : { nodes: [], webhooks: [], owner_node: "", limits: DEFAULT_LIMITS };
    this.generation = 0; // bumps on every new configuration
    this.rate = new Map(); // in memory: an idle object has no traffic to limit
  }

  all(query, ...params) {
    return this.sql.exec(query, ...params).toArray();
  }

  async fetch(request) {
    try {
      return await this.route(request, new URL(request.url));
    } catch {
      return fail(503, "unavailable");
    }
  }

  async route(request, url) {
    const path = url.pathname;
    if (path.startsWith("/h/")) return this.receive(request, path.slice(3));

    if (path.startsWith("/admin/")) {
      const token = bearer(request);
      if (token === null || !equal(await sha256(token), String(this.env.ADMIN_HASH).toLowerCase())) {
        return fail(401, "unauthorized");
      }
      if (path === "/admin/status") return json(200, this.status());
      return this.configure(request);
    }

    const node = await this.authenticate(request);
    if (!node) return fail(401, "unauthorized");
    switch (path) {
      case "/node/connect":
        return this.connect(request, node);
      case "/node/events":
        return this.events(node, url.searchParams.get("limit"));
      case "/node/ack":
        return this.ack(request, node);
      case "/node/interests":
        return this.interests(request, node);
      default:
        return json(200, this.status());
    }
  }

  async authenticate(request) {
    const id = request.headers.get("x-dory-node") ?? "";
    const digest = await sha256(bearer(request) ?? "");
    const node = this.config.nodes.find((n) => n.id === id);
    const ok = equal(digest, node?.token_hash ?? "0".repeat(64));
    // Looked up again: the node may have been revoked while hashing.
    return ok && node && this.config.nodes.includes(node) ? node : null;
  }

  // ---- public entry ----

  async receive(request, id) {
    const webhook = this.config.webhooks.find((w) => w.id === id);
    if (!webhook?.enabled) return fail(404, "not_found");
    const headers = request.headers;
    const meta = {
      webhook: id,
      event: (headers.get("x-github-event") ?? "").replace(/[^A-Za-z0-9_.-]/g, "").slice(0, 64),
      test: headers.get("x-dory-test") === "1" ? 1 : 0,
      size: 0,
    };
    const { limits } = this.config;

    if (!this.allow(meta, limits.rate_per_minute)) return fail(429, "rate_limited");

    const { body, size } = await readBody(request, limits.max_bytes);
    meta.size = size;
    if (!body) {
      this.reject(meta, "rejected", "size");
      return fail(413, "too_large");
    }

    const now = Date.now();
    const verified = await verify(webhook, headers, body, bearer(request), now);
    if (!verified) {
      this.reject(meta, "rejected", "signature");
      return fail(401, "unauthorized");
    }

    const saved = { ...verified.saved };
    for (const name of SAVED_HEADERS) {
      const value = headers.get(name);
      if (value !== null) saved[name] = value.slice(0, MAX_HEADER);
    }
    const plaintext = enc.encode(
      JSON.stringify({
        method: request.method,
        content_type: saved["content-type"] ?? "",
        headers: saved,
        body_b64: base64(body),
      }),
    );

    // Crypto yields to other requests: seal again if the configuration moved.
    for (let attempt = 0; attempt < 3; attempt++) {
      const generation = this.generation;
      if (!this.config.webhooks.find((w) => w.id === id)?.enabled) return fail(404, "not_found");
      const early = this.refusal(meta, verified.keys);
      if (early) return early;

      const sealed = await this.seal(id, plaintext);
      if (generation !== this.generation) continue;

      const refused = this.refusal(meta, verified.keys);
      if (refused) return refused;
      const expiresAt = this.store(meta, sealed, verified.keys);
      await this.wake(expiresAt);
      for (const k of sealed.keys) if (k.state === 1) this.notify(k.node);
      return json(202, { id: sealed.id });
    }
    return fail(503, "unavailable");
  }

  // Fixed one minute window. Only the first refusal of a window is written; the
  // rest are added to the counter later, so a flood does not spend row writes.
  allow(meta, perMinute) {
    const now = Date.now();
    let window = this.rate.get(meta.webhook);
    if (!window || now - window.start >= 60_000) {
      if (window?.suppressed) this.count(meta.webhook, "rejected", window.suppressed);
      window = { start: now, count: 0, noted: false, suppressed: 0 };
      this.rate.set(meta.webhook, window);
    }
    if (window.count < perMinute) {
      window.count++;
      return true;
    }
    if (window.noted) window.suppressed++;
    else {
      window.noted = true;
      this.reject(meta, "rejected", "rate");
    }
    return false;
  }

  count(webhookID, column, amount = 1) {
    this.sql.exec(
      `INSERT INTO counters (webhook_id, ${column}) VALUES (?, ?)
       ON CONFLICT (webhook_id) DO UPDATE SET ${column} = ${column} + excluded.${column}`,
      webhookID,
      amount,
    );
  }

  reject(meta, status, reason) {
    if (!this.config.webhooks.some((w) => w.id === meta.webhook)) return;
    const now = Date.now();
    this.ctx.storage.transactionSync(() => {
      this.count(meta.webhook, status === "overflow" ? "overflowed" : "rejected");
      this.sql.exec(
        `INSERT INTO events (id, webhook_id, event, status, reason, size, test, received_at, expires_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0)`,
        crypto.randomUUID(), meta.webhook, meta.event, status, reason, meta.size, meta.test, now,
      );
      this.sql.exec(
        `DELETE FROM events WHERE seq IN (SELECT seq FROM events WHERE webhook_id = ?
         AND status IN ('rejected', 'overflow') ORDER BY seq DESC LIMIT -1 OFFSET ?)`,
        meta.webhook,
        MAX_REJECTIONS,
      );
    });
    this.ctx.waitUntil(this.wake(now + HOUR));
  }

  // The response for a delivery that must not be queued, if any.
  refusal(meta, keys) {
    const now = Date.now();
    for (const key of keys) {
      const row = this.all(
        "SELECT event_id FROM seen WHERE webhook_id = ? AND key = ? AND expires_at > ?",
        meta.webhook, key, now,
      )[0];
      if (row) return json(200, { id: row.event_id, duplicate: true });
    }
    const pending = this.all(
      `SELECT COUNT(*) AS total, COALESCE(SUM(webhook_id = ?), 0) AS own FROM events
       WHERE status = 'pending' AND expires_at > ?`,
      meta.webhook, now,
    )[0];
    const { limits } = this.config;
    const reason =
      pending.own >= limits.pending_per_webhook ? "webhook_full" : pending.total >= limits.pending_total ? "total_full" : "";
    if (!reason) return null;
    this.reject(meta, "overflow", reason);
    return fail(429, "queue_full");
  }

  // Encrypts the delivery and wraps its key for the recipients and the owner.
  async seal(webhookID, plaintext) {
    const { nodes, owner_node: owner, limits } = this.config;
    const interested = new Set(
      this.all("SELECT node_id FROM interests WHERE webhook_id = ?", webhookID).map((r) => r.node_id),
    );
    let recipients = new Set(nodes.filter((n) => interested.has(n.id) || this.connected(n.id)).map((n) => n.id));
    if (recipients.size === 0) recipients = new Set([owner]);

    const id = crypto.randomUUID();
    const rawKey = crypto.getRandomValues(new Uint8Array(32));
    const key = await crypto.subtle.importKey("raw", rawKey, "AES-GCM", false, ["encrypt"]);
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ciphertext = await crypto.subtle.encrypt(
      { name: "AES-GCM", iv, additionalData: enc.encode(`dory-relay-v1|${id}|${webhookID}`) },
      key,
      plaintext,
    );
    const keys = [];
    for (const node of nodes) {
      if (!recipients.has(node.id) && node.id !== owner) continue;
      keys.push({ ...(await wrapKey(rawKey, node, id)), state: recipients.has(node.id) ? 1 : 0 });
    }
    return { id, iv: base64(iv), ciphertext, keys, retention: limits.retention_hours * HOUR };
  }

  // Event and replay memory are written in one transaction.
  store(meta, sealed, keys) {
    const now = Date.now();
    const expiresAt = now + sealed.retention;
    const remember = now + Math.max(this.config.limits.history_days * DAY, sealed.retention);
    this.ctx.storage.transactionSync(() => {
      this.sql.exec(
        `INSERT INTO events (id, webhook_id, event, status, reason, size, test, received_at, expires_at, ciphertext, iv)
         VALUES (?, ?, ?, 'pending', '', ?, ?, ?, ?, ?, ?)`,
        sealed.id, meta.webhook, meta.event, meta.size, meta.test, now, expiresAt, sealed.ciphertext, sealed.iv,
      );
      for (const k of sealed.keys) {
        this.sql.exec(
          "INSERT INTO recipients (event_id, node_id, state, epk, iv, wrapped) VALUES (?, ?, ?, ?, ?, ?)",
          sealed.id, k.node, k.state, k.epk, k.iv, k.wrapped,
        );
      }
      for (const key of keys) {
        this.sql.exec(
          "INSERT OR REPLACE INTO seen (webhook_id, key, event_id, expires_at) VALUES (?, ?, ?, ?)",
          meta.webhook, key, sealed.id, remember,
        );
      }
      this.count(meta.webhook, "received");
      this.sql.exec("UPDATE counters SET last_event_at = ? WHERE webhook_id = ?", now, meta.webhook);
    });
    return expiresAt;
  }

  // Drops the encrypted content and keeps the history line.
  finish(eventID, status, reason = "") {
    this.sql.exec(
      "UPDATE events SET status = ?, reason = ?, ciphertext = NULL, iv = NULL WHERE id = ?",
      status, reason, eventID,
    );
    this.sql.exec("DELETE FROM recipients WHERE event_id = ?", eventID);
  }

  // ---- administration ----

  async configure(request) {
    const { value, error } = await readJSON(request, ADMIN_BYTES);
    if (error) return error;
    let next;
    try {
      next = await parseConfig(value);
    } catch {
      return fail(400, "invalid_config");
    }

    const previous = this.config;
    const dropped = []; // nodes whose pending keys are no longer usable
    const closed = []; // nodes whose sockets were authorized with old credentials
    for (const old of previous.nodes) {
      const node = next.nodes.find((n) => n.id === old.id);
      if (!node || node.public_key !== old.public_key) dropped.push({ id: old.id, removed: !node });
      if (!node || node.token_hash !== old.token_hash) closed.push(old.id);
    }
    const reassigned = [];
    this.ctx.storage.transactionSync(() => {
      this.sql.exec("INSERT OR REPLACE INTO config (id, data) VALUES (1, ?)", JSON.stringify(next));
      for (const old of previous.webhooks) {
        if (next.webhooks.some((w) => w.id === old.id)) continue;
        for (const e of this.all("SELECT id FROM events WHERE webhook_id = ? AND status = 'pending'", old.id)) {
          this.finish(e.id, "expired", "webhook_removed");
        }
        this.sql.exec("DELETE FROM counters WHERE webhook_id = ?", old.id);
        this.sql.exec("DELETE FROM interests WHERE webhook_id = ?", old.id);
      }
      for (const { id, removed } of dropped) {
        if (removed) this.sql.exec("DELETE FROM interests WHERE node_id = ?", id);
        const affected = this.all("SELECT event_id FROM recipients WHERE node_id = ?", id);
        this.sql.exec("DELETE FROM recipients WHERE node_id = ?", id);
        for (const { event_id: eventID } of affected) {
          if (this.settle(eventID, next.owner_node)) reassigned.push(next.owner_node);
        }
      }
    });
    this.config = next;
    this.generation++;
    for (const id of closed) {
      for (const ws of this.ctx.getWebSockets(id)) this.close(ws, 4001, "revoked");
    }
    for (const id of new Set(reassigned)) this.notify(id);
    return json(200, { ok: true });
  }

  // After losing recipients. Returns true if the event moved to the owner.
  settle(eventID, owner) {
    const rows = this.all("SELECT node_id, state FROM recipients WHERE event_id = ?", eventID);
    if (rows.some((r) => r.state === 1)) return false;
    const event = this.all("SELECT webhook_id, status FROM events WHERE id = ?", eventID)[0];
    if (event?.status !== "pending") return false;
    if (rows.some((r) => r.state === 2)) {
      this.finish(eventID, "delivered");
    } else if (rows.some((r) => r.node_id === owner)) {
      this.sql.exec("UPDATE recipients SET state = 1 WHERE event_id = ? AND node_id = ?", eventID, owner);
      return true;
    } else {
      this.finish(eventID, "expired", "revoked");
      this.count(event.webhook_id, "expired");
    }
    return false;
  }

  status() {
    const now = Date.now();
    const iso = (ms) => new Date(ms).toISOString();
    const pending = new Map(
      this.all(
        "SELECT webhook_id, COUNT(*) AS n FROM events WHERE status = 'pending' AND expires_at > ? GROUP BY webhook_id",
        now,
      ).map((r) => [r.webhook_id, r.n]),
    );
    const counters = new Map(this.all("SELECT * FROM counters").map((r) => [r.webhook_id, r]));
    const webhooks = this.config.webhooks.map(({ id }) => {
      const c = counters.get(id);
      return {
        id,
        received: c?.received ?? 0,
        rejected: (c?.rejected ?? 0) + (this.rate.get(id)?.suppressed ?? 0),
        expired: c?.expired ?? 0,
        overflowed: c?.overflowed ?? 0,
        pending: pending.get(id) ?? 0,
        ...(c?.last_event_at ? { last_event_at: iso(c.last_event_at) } : {}),
      };
    });
    const history = this.all(
      `SELECT id, webhook_id, event, status, reason, size, test, received_at, expires_at
       FROM events ORDER BY seq DESC LIMIT ?`,
      HISTORY_PAGE,
    ).map((e) => ({
      id: e.id,
      webhook_id: e.webhook_id,
      ...(e.event ? { event: e.event } : {}),
      // The alarm may not have run yet.
      status: e.status === "pending" && e.expires_at <= now ? "expired" : e.status,
      ...(e.reason ? { reason: e.reason } : {}),
      size: e.size,
      ...(e.test ? { test: true } : {}),
      received_at: iso(e.received_at),
    }));
    return {
      version: this.env.VERSION,
      pending: [...pending.values()].reduce((a, b) => a + b, 0),
      webhooks,
      history,
      nodes: this.config.nodes.map(({ id }) => ({ id, connected: this.connected(id) })),
    };
  }

  // ---- nodes ----

  connected(nodeID) {
    return this.ctx.getWebSockets(nodeID).some((ws) => ws.readyState === 1);
  }

  notify(nodeID) {
    for (const ws of this.ctx.getWebSockets(nodeID)) {
      try {
        ws.send(JSON.stringify({ type: "events" }));
      } catch {
        // closing socket: the node asks again when it reconnects
      }
    }
  }

  close(ws, code, reason) {
    try {
      ws.close(code, reason);
    } catch {
      // already closed
    }
  }

  connect(request, node) {
    if (request.headers.get("upgrade")?.toLowerCase() !== "websocket") return fail(426, "upgrade_required");
    const [client, server] = Object.values(new WebSocketPair());
    this.ctx.acceptWebSocket(server, [node.id]);
    const waiting = this.all(
      `SELECT 1 AS n FROM recipients r JOIN events e ON e.id = r.event_id
       WHERE r.node_id = ? AND r.state = 1 AND e.status = 'pending' AND e.expires_at > ? LIMIT 1`,
      node.id, Date.now(),
    ).length;
    if (waiting) server.send(JSON.stringify({ type: "events" }));
    return new Response(null, { status: 101, webSocket: client });
  }

  webSocketMessage() {} // the socket only carries notices to the node

  webSocketClose(ws) {
    this.close(ws, 1000, "closed");
  }

  webSocketError(ws) {
    this.close(ws, 1011, "error");
  }

  events(node, rawLimit) {
    const limit = Math.min(Math.max(Math.trunc(Number(rawLimit)) || 20, 1), 100);
    const rows = this.all(
      `SELECT e.id, e.webhook_id, e.received_at, e.expires_at, e.iv, LENGTH(e.ciphertext) AS bytes,
              r.epk, r.iv AS key_iv, r.wrapped
       FROM recipients r JOIN events e ON e.id = r.event_id
       WHERE r.node_id = ? AND r.state = 1 AND e.status = 'pending' AND e.expires_at > ?
       ORDER BY e.seq LIMIT ?`,
      node.id, Date.now(), limit + 1,
    );
    const events = [];
    let total = 0;
    for (const row of rows.slice(0, limit)) {
      total += Math.ceil(row.bytes / 3) * 4 + 1024;
      if (events.length > 0 && total > RESPONSE_BYTES) break;
      const { ciphertext } = this.all("SELECT ciphertext FROM events WHERE id = ?", row.id)[0];
      events.push({
        v: PROTOCOL,
        id: row.id,
        webhook_id: row.webhook_id,
        received_at: new Date(row.received_at).toISOString(),
        expires_at: new Date(row.expires_at).toISOString(),
        ciphertext: base64(ciphertext),
        iv: row.iv,
        key: { epk: row.epk, iv: row.key_iv, wrapped: row.wrapped },
      });
    }
    return json(200, { events, more: events.length < rows.length });
  }

  async ack(request, node) {
    const { value, error } = await readJSON(request, NODE_BYTES);
    if (error) return error;
    if (!Array.isArray(value.ids) || value.ids.length > 500) return fail(400, "invalid_ids");
    this.ctx.storage.transactionSync(() => {
      for (const id of value.ids) {
        if (typeof id !== "string") continue;
        const own = this.all("SELECT state FROM recipients WHERE event_id = ? AND node_id = ?", id, node.id)[0];
        if (own?.state !== 1) continue;
        this.sql.exec("UPDATE recipients SET state = 2 WHERE event_id = ? AND node_id = ?", id, node.id);
        const left = this.all("SELECT 1 AS n FROM recipients WHERE event_id = ? AND state = 1 LIMIT 1", id);
        if (left.length === 0) this.finish(id, "delivered");
      }
    });
    return json(200, { ok: true });
  }

  async interests(request, node) {
    const { value, error } = await readJSON(request, NODE_BYTES);
    if (error) return error;
    const list = value.webhooks;
    if (!Array.isArray(list) || list.length > 1000 || !list.every((id) => typeof id === "string" && NAME.test(id))) {
      return fail(400, "invalid_webhooks");
    }
    // The node may have been revoked while its body arrived.
    if (!this.config.nodes.some((n) => n.id === node.id)) return fail(401, "unauthorized");
    this.ctx.storage.transactionSync(() => {
      this.sql.exec("DELETE FROM interests WHERE node_id = ?", node.id);
      for (const id of list) {
        this.sql.exec("INSERT OR IGNORE INTO interests (node_id, webhook_id) VALUES (?, ?)", node.id, id);
      }
    });
    return json(200, { ok: true });
  }

  // ---- expiry ----

  async wake(at) {
    const current = await this.ctx.storage.getAlarm();
    if (current === null || current > at) await this.ctx.storage.setAlarm(at);
  }

  async alarm() {
    const now = Date.now();
    this.ctx.storage.transactionSync(() => {
      for (const e of this.all("SELECT id, webhook_id FROM events WHERE status = 'pending' AND expires_at <= ?", now)) {
        this.finish(e.id, "expired");
        this.count(e.webhook_id, "expired");
      }
      this.sql.exec(
        "DELETE FROM events WHERE status <> 'pending' AND received_at <= ?",
        now - this.config.limits.history_days * DAY,
      );
      this.sql.exec("DELETE FROM seen WHERE expires_at <= ?", now);
    });
    const left = this.all(
      `SELECT (SELECT MIN(expires_at) FROM events WHERE status = 'pending') AS next,
              EXISTS (SELECT 1 FROM events) OR EXISTS (SELECT 1 FROM seen) AS stored`,
    )[0];
    // Hourly sweep while there is something left to forget.
    if (left.stored) await this.ctx.storage.setAlarm(Math.min(left.next ?? Infinity, now + HOUR));
  }
}
