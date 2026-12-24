#!/usr/bin/env node
// Local Cloudflare simulator for the personal relay (ADR-069). Development only:
// it never talks to Cloudflare and never logs tokens, codes or secrets.
import { createHash, createHmac, randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createServer, request as httpRequest } from "node:http";
import { connect } from "node:net";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { convertV4MiniflareOptions, Miniflare } from "miniflare";

const HOST = "127.0.0.1";
const CLIENT_ID = "dory-dev";
const REDIRECT_URI = "http://127.0.0.1:8977/oauth/callback";
const SCRIPT_NAME = /^[a-z0-9][a-z0-9_-]{0,62}$/;
const SUBDOMAIN = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;
const FAILURES = ["upload", "onboarding", "denied"];
const MAX_BODY = 8 << 20;
const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

const { values: args } = parseArgs({
  options: {
    port: { type: "string", default: "8978" },
    data: { type: "string", default: join(root, ".dev-data/relay-sim") },
    accounts: { type: "string", default: "1" },
    fail: { type: "string", multiple: true, default: [] },
    offline: { type: "boolean", default: false },
  },
});

const port = Number(args.port);
const data = resolve(args.data);
const flags = { accounts: Number(args.accounts), offline: args.offline, fail: new Set(args.fail) };
if (!Number.isInteger(port) || port < 1 || port > 65535) exit("--port no válido");
if (![1, 2].includes(flags.accounts)) exit("--accounts admite 1 o 2");
if (args.fail.some((f) => !FAILURES.includes(f))) exit(`--fail admite ${FAILURES.join(", ")}`);

function exit(message) {
  console.error(message);
  process.exit(1);
}

// ---- persisted state ----

mkdirSync(join(data, "scripts"), { recursive: true, mode: 0o700 });
const stateFile = join(data, "state.json");
let state = { subdomains: {}, scripts: {} };
try {
  state = JSON.parse(readFileSync(stateFile, "utf8"));
} catch (error) {
  if (error.code !== "ENOENT") exit(`no se puede leer ${stateFile}`);
}

function save() {
  writeFileSync(`${stateFile}.tmp`, JSON.stringify(state, null, 2), { mode: 0o600 });
  renameSync(`${stateFile}.tmp`, stateFile);
}

const moduleFile = (name) => join(data, "scripts", `${name}.js`);
const storageDir = (name) => join(data, "storage", name);
const getScript = (name) => (Object.hasOwn(state.scripts, name) ? state.scripts[name] : undefined);

// ---- Miniflare, one instance per script ----

const running = new Map(); // name -> Promise<Miniflare>
const sockets = new Set(); // upgraded connections, dropped when going offline

function start(name) {
  if (!running.has(name)) {
    const script = state.scripts[name];
    const boot = (async () => {
      const mf = new Miniflare({
        ...convertV4MiniflareOptions({
          name,
          host: HOST,
          port: 0,
          modules: true,
          script: readFileSync(moduleFile(name), "utf8"),
          compatibilityDate: script.compatibilityDate,
          bindings: script.bindings,
          durableObjects: Object.fromEntries(
            script.durableObjects.map((d) => [d.name, { className: d.className, useSQLite: true }]),
          ),
          resourcePersistencePath: storageDir(name),
          cf: false, // otherwise Miniflare fetches request.cf from Cloudflare
          telemetry: { enabled: false },
          outboundService: () => new Response("outbound disabled", { status: 403 }),
        }),
      });
      try {
        await mf.ready;
      } catch (error) {
        await mf.dispose().catch(() => {});
        throw error;
      }
      return mf;
    })();
    running.set(name, boot);
    boot.catch(() => running.delete(name));
  }
  return running.get(name);
}

async function stop(name) {
  const boot = running.get(name);
  running.delete(name);
  if (boot) await boot.then((mf) => mf.dispose()).catch(() => {});
}

// ---- helpers ----

function send(res, status, body, type = "application/json") {
  res.writeHead(status, { "content-type": type, "cache-control": "no-store" });
  res.end(typeof body === "string" ? body : JSON.stringify(body));
}

const ok = (res, result, extra) => send(res, 200, { success: true, errors: [], messages: [], result, ...extra });
const apiError = (res, status, code, message) =>
  send(res, status, { success: false, errors: [{ code, message }], messages: [], result: null });

async function readBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY) throw new Error("body too large");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

const form = async (req) => new URLSearchParams((await readBody(req)).toString("utf8"));
const escape = (s) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

// Consumes a one-shot failure.
const failing = (name) => flags.fail.delete(name);

// ---- OAuth ----

const codes = new Map(); // code -> {challenge, expires}
const tokens = new Set(); // in memory: a restart revokes them all
const AUTH_PARAMS = ["client_id", "redirect_uri", "response_type", "code_challenge", "code_challenge_method", "state", "scope"];

function checkAuthorize(q) {
  if (q.get("client_id") !== CLIENT_ID) return `client_id no válido (se espera ${CLIENT_ID})`;
  if (q.get("redirect_uri") !== REDIRECT_URI) return "redirect_uri no válido";
  if (q.get("response_type") !== "code") return "response_type no válido";
  if (q.get("code_challenge_method") !== "S256" || !q.get("code_challenge")) return "falta PKCE S256";
  if (!q.get("state")) return "falta state";
  return "";
}

function page(res, status, title, content) {
  send(
    res,
    status,
    `<!doctype html><html lang="es"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title}</title><body style="font-family:system-ui;max-width:32rem;margin:3rem auto;padding:0 1rem">
<p style="border:2px solid;padding:.5rem 1rem"><strong>Simulación, no es Cloudflare</strong></p><h1>${title}</h1>${content}</body></html>`,
    "text/html; charset=utf-8",
  );
}

async function oauth(req, res, url) {
  if (url.pathname === "/oauth2/auth" && req.method === "GET") {
    const error = checkAuthorize(url.searchParams);
    if (error) return page(res, 400, "Solicitud no válida", `<p>${escape(error)}</p>`);
    const hidden = AUTH_PARAMS.map(
      (n) => `<input type="hidden" name="${n}" value="${escape(url.searchParams.get(n) ?? "")}">`,
    ).join("");
    return page(
      res,
      200,
      "Autorizar Dory",
      `<p>Dory pide permiso para gestionar Workers en tu cuenta.</p><p>Permisos: ${escape(url.searchParams.get("scope") ?? "")}</p>
<form method="post" action="/oauth2/auth">${hidden}<button name="decision" value="allow">Autorizar</button>
<button name="decision" value="deny">Denegar</button></form>`,
    );
  }
  if (req.method !== "POST") return send(res, 404, { error: "not_found" });
  const body = await form(req);

  if (url.pathname === "/oauth2/auth") {
    const error = checkAuthorize(body);
    if (error) return page(res, 400, "Solicitud no válida", `<p>${escape(error)}</p>`);
    const back = new URL(REDIRECT_URI);
    back.searchParams.set("state", body.get("state"));
    if (body.get("decision") !== "allow" || failing("denied")) {
      back.searchParams.set("error", "access_denied");
    } else {
      const code = randomBytes(24).toString("base64url");
      codes.set(code, { challenge: body.get("code_challenge"), expires: Date.now() + 600_000 });
      back.searchParams.set("code", code);
    }
    res.writeHead(302, { location: back.href, "cache-control": "no-store", "referrer-policy": "no-referrer" });
    return res.end();
  }
  if (url.pathname === "/oauth2/token") {
    const bad = (error) => send(res, 400, { error });
    if (body.get("grant_type") !== "authorization_code") return bad("unsupported_grant_type");
    if (body.get("client_id") !== CLIENT_ID) return bad("invalid_client");
    const grant = codes.get(body.get("code"));
    codes.delete(body.get("code")); // single use
    if (!grant || grant.expires < Date.now() || body.get("redirect_uri") !== REDIRECT_URI) return bad("invalid_grant");
    const challenge = createHash("sha256").update(body.get("code_verifier") ?? "").digest("base64url");
    if (challenge !== grant.challenge) return bad("invalid_grant");
    const token = randomBytes(32).toString("base64url");
    tokens.add(token);
    return send(res, 200, { access_token: token, token_type: "bearer", expires_in: 3600 });
  }
  if (url.pathname === "/oauth2/revoke") {
    if (body.get("client_id") !== CLIENT_ID) return send(res, 400, { error: "invalid_client" });
    tokens.delete(body.get("token"));
    return send(res, 200, {});
  }
  return send(res, 404, { error: "not_found" });
}

// ---- API ----

const accounts = () =>
  [
    { id: "0".repeat(31) + "1", name: "Cuenta demo" },
    { id: "0".repeat(31) + "2", name: "Cuenta demo 2" },
  ].slice(0, flags.accounts);

// Uploads and deletions run one at a time.
let queue = Promise.resolve();
const serial = (task) => (queue = queue.then(task, task));

async function upload(req, res, account, name) {
  const raw = await readBody(req);
  if (failing("upload")) return apiError(res, 500, 10000, "simulated upload failure");
  if (failing("onboarding")) return apiError(res, 403, 10034, "simulated: verify your email address");

  let meta, source;
  try {
    const parts = await new Response(raw, { headers: { "content-type": req.headers["content-type"] } }).formData();
    const metadata = parts.get("metadata"); // a File when sent with a filename
    meta = JSON.parse(typeof metadata === "string" ? metadata : await metadata.text());
    source = await parts.get(meta.main_module).text();
  } catch {
    return apiError(res, 400, 10021, "invalid multipart upload");
  }

  const previous = getScript(name);
  if (previous && previous.account !== account) {
    return apiError(res, 409, 10040, "the simulator keeps script names unique across accounts");
  }
  const bindings = {};
  const durableObjects = [];
  for (const b of meta.bindings ?? []) {
    if (b.type === "durable_object_namespace") durableObjects.push({ name: b.name, className: b.class_name });
    else if (b.type === "secret_text" || b.type === "plain_text") bindings[b.name] = b.text;
    else return apiError(res, 400, 10021, `unsupported binding type: ${b.type}`);
  }
  if (meta.migrations && previous?.migrationTag) return apiError(res, 412, 10079, "migration tag precondition failed");
  const migrationTag = meta.migrations?.new_tag ?? previous?.migrationTag ?? "";
  const migrated = previous?.classes ?? meta.migrations?.new_sqlite_classes ?? [];
  if (durableObjects.some((d) => !migrated.includes(d.className))) {
    return apiError(res, 400, 10061, "Durable Object class without a SQLite migration");
  }

  await stop(name);
  const oldSource = previous ? readFileSync(moduleFile(name), "utf8") : null;
  writeFileSync(moduleFile(name), source, { mode: 0o600 });
  state.scripts[name] = {
    account,
    tags: meta.tags ?? [],
    migrationTag,
    classes: migrated,
    compatibilityDate: meta.compatibility_date,
    bindings,
    durableObjects,
    published: previous?.published ?? false,
  };
  try {
    await start(name);
  } catch (error) {
    // Keep the previous deployment, as Cloudflare rejects a broken module.
    if (previous) {
      state.scripts[name] = previous;
      writeFileSync(moduleFile(name), oldSource);
    } else {
      delete state.scripts[name];
      rmSync(moduleFile(name), { force: true });
    }
    console.error(`no se pudo arrancar ${name}: ${error.message}`);
    return apiError(res, 400, 10021, "the Worker failed to start");
  }
  save();
  return ok(res, { id: name });
}

async function api(req, res, url) {
  const token = /^Bearer (\S+)$/.exec(req.headers.authorization ?? "")?.[1];
  if (!tokens.has(token)) return apiError(res, 401, 10000, "Authentication error");

  const path = url.pathname.slice("/client/v4".length);
  if (path === "/accounts" && req.method === "GET") {
    const list = accounts();
    const first = (url.searchParams.get("page") ?? "1") === "1";
    return ok(res, first ? list : [], { result_info: { page: first ? 1 : 2, total_pages: 1, count: list.length } });
  }
  const match = /^\/accounts\/([^/]+)\/workers\/(.+)$/.exec(path);
  const account = match?.[1];
  if (!match || !accounts().some((a) => a.id === account)) return apiError(res, 404, 7003, "not found");
  const route = match[2].split("/");

  if (route.join("/") === "subdomain") {
    if (req.method === "GET") {
      const subdomain = state.subdomains[account];
      return subdomain ? ok(res, { subdomain }) : apiError(res, 404, 10007, "subdomain not found");
    }
    if (req.method === "PUT") {
      const { subdomain } = JSON.parse(await readBody(req));
      if (!SUBDOMAIN.test(subdomain)) return apiError(res, 400, 10022, "invalid subdomain");
      if (Object.entries(state.subdomains).some(([a, s]) => a !== account && s === subdomain)) {
        return apiError(res, 409, 10031, "subdomain taken");
      }
      state.subdomains[account] = subdomain;
      save();
      return ok(res, { subdomain });
    }
  }
  if (route[0] !== "scripts") return apiError(res, 404, 7003, "not found");
  if (route.length === 1 && req.method === "GET") {
    const list = Object.entries(state.scripts)
      .filter(([, s]) => s.account === account)
      .map(([id, s]) => ({ id, tags: s.tags, migration_tag: s.migrationTag }));
    return ok(res, list);
  }
  const name = route[1];
  if (!SCRIPT_NAME.test(name ?? "")) return apiError(res, 404, 10007, "script not found");
  if (route.length === 2 && req.method === "PUT") return serial(() => upload(req, res, account, name));

  if (getScript(name)?.account !== account) return apiError(res, 404, 10007, "script not found");
  if (route.length === 2 && req.method === "DELETE") {
    return serial(async () => {
      await stop(name);
      delete state.scripts[name];
      save();
      rmSync(moduleFile(name), { force: true });
      rmSync(storageDir(name), { recursive: true, force: true });
      return ok(res, null);
    });
  }
  if (route.length === 3 && route[2] === "subdomain" && req.method === "POST") {
    const { enabled } = JSON.parse(await readBody(req));
    state.scripts[name].published = enabled === true;
    save();
    return ok(res, { enabled: enabled === true, previews_enabled: false });
  }
  return apiError(res, 404, 7003, "not found");
}

// ---- control ----

async function control(req, res, url) {
  const current = () => ({ accounts: flags.accounts, offline: flags.offline, fail: [...flags.fail] });
  if (req.method === "GET" && url.pathname === "/control") return send(res, 200, current());
  if (req.method !== "POST") return send(res, 404, { error: "not_found" });
  // A web page open in the browser must not drive the simulator.
  if (req.headers.origin) return send(res, 403, { error: "forbidden" });
  const input = JSON.parse((await readBody(req)).toString("utf8") || "{}");
  if (url.pathname === "/control/github") {
    if (typeof input.repo !== "string") return send(res, 400, { error: "repo" });
    defineGitHub(input);
    return send(res, 200, { ok: true });
  }
  if (url.pathname === "/control/github/deliver") {
    if (!input.url || !input.secret || !input.event) return send(res, 400, { error: "url, secret, event" });
    return send(res, 200, await deliver(input));
  }
  if (url.pathname === "/control/offline") {
    flags.offline = input.offline !== false;
    if (flags.offline) for (const socket of sockets) socket.destroy();
  } else if (url.pathname === "/control/accounts") {
    if (![1, 2].includes(input.accounts)) return send(res, 400, { error: "accounts: 1 | 2" });
    flags.accounts = input.accounts;
  } else if (url.pathname === "/control/fail") {
    if (input.fail === null) flags.fail.clear();
    else if (FAILURES.includes(input.fail)) flags.fail.add(input.fail);
    else return send(res, 400, { error: `fail: ${FAILURES.join(" | ")} | null` });
  } else return send(res, 404, { error: "not_found" });
  return send(res, 200, current());
}

// ---- GitHub ----

// In memory stand-in of the REST API Dory reads. Hook secrets are never
// returned or logged.
const GITHUB_TOKEN = "dory-dev-github";
const repos = new Map(); // "owner/name" lower case -> {pulls, branches, commits, hooks, denyHooks}
let nextId = 1000;

function repository(name) {
  const key = name.toLowerCase();
  if (!repos.has(key)) repos.set(key, { pulls: {}, branches: {}, commits: {}, hooks: [], denyHooks: false });
  return repos.get(key);
}

const now = () => new Date().toISOString().replace(/\.\d+Z$/, "Z");

// {repo, pull?: {number, sha, branch, ...}, branch?: {name, sha},
//  commit?: {sha, checks: [{name, status, conclusion, workflow, attempt}], statuses: [{context, state}]},
//  denyHooks?: bool}
function defineGitHub(input) {
  const repo = repository(input.repo);
  if (typeof input.denyHooks === "boolean") repo.denyHooks = input.denyHooks;
  if (input.pull) {
    const { number, sha, branch, ...rest } = input.pull;
    const old = repo.pulls[number];
    repo.pulls[number] = {
      number,
      title: `PR ${number}`,
      state: "open",
      draft: false,
      user: { login: "dev" },
      html_url: `https://github.com/${input.repo}/pull/${number}`,
      created_at: now(),
      closed_at: null,
      merged_at: null,
      ...old,
      ...rest,
      head: { ref: branch ?? old?.head.ref ?? "feature", sha: sha ?? old?.head.sha ?? "0".repeat(40) },
      updated_at: now(),
    };
    repo.branches[repo.pulls[number].head.ref] = repo.pulls[number].head.sha;
  }
  if (input.branch) repo.branches[input.branch.name] = input.branch.sha;
  if (input.commit) {
    const { sha, checks = [], statuses = [] } = input.commit;
    repo.commits[sha] = {
      // A check keeps its id until its attempt changes, like a real rerun.
      checks: checks.map((c) => {
        const attempt = c.attempt ?? 1;
        const old = repo.commits[sha]?.checks.find((o) => o.name === c.name && o.attempt === attempt);
        const check = { workflow: "CI", status: "completed", conclusion: "success", ...c, attempt, id: old?.id ?? ++nextId };
        // Fixed when it ends: Dory trusts a success only once it is old enough.
        const same = old?.status === check.status && old?.conclusion === check.conclusion;
        return { ...check, at: same ? old.at : now() };
      }),
      statuses: statuses.map((s) => ({ state: "success", ...s, id: ++nextId, updated_at: now() })),
    };
  }
}

function commitView(commit, path, sha, url) {
  const checks = commit?.checks ?? [];
  const done = (c) => c.status === "completed";
  if (path === "check-runs") {
    return {
      total_count: checks.length,
      check_runs: checks.map((c) => ({
        id: c.id,
        name: c.name,
        status: c.status,
        conclusion: done(c) ? c.conclusion : null,
        completed_at: done(c) ? c.at : null,
        head_sha: sha,
        html_url: url,
        check_suite: { id: c.id },
      })),
    };
  }
  if (path === "check-suites") {
    return {
      total_count: checks.length,
      check_suites: checks.map((c) => ({
        id: c.id,
        status: c.status,
        conclusion: done(c) ? c.conclusion : null,
        updated_at: c.at,
        latest_check_runs_count: 1,
        app: { slug: "github-actions", name: "GitHub Actions" },
      })),
    };
  }
  const statuses = commit?.statuses ?? [];
  return { total_count: statuses.length, statuses };
}

async function github(req, res, url) {
  if (req.headers.authorization !== `Bearer ${GITHUB_TOKEN}`) return send(res, 401, { message: "Bad credentials" });
  const path = url.pathname.slice("/github".length);
  if (path === "/user") return send(res, 200, { login: "dev" });
  if (path === "/graphql") {
    const empty = { nodes: [] };
    return send(res, 200, {
      data: { viewer: { login: "dev" }, repository: { pullRequests: empty, issues: empty, closedIssues: empty } },
    });
  }
  const match = /^\/repos\/([^/]+\/[^/]+)\/(.+)$/.exec(path);
  if (!match) return send(res, 404, { message: "Not Found" });
  const [, name, rest] = match;
  const repo = repository(name);
  const route = rest.split("/").map(decodeURIComponent);
  const html = `https://github.com/${name}`;
  const branch = (n) => ({ name: n, commit: { sha: repo.branches[n] } });

  if (route[0] === "hooks") {
    if (repo.denyHooks) return send(res, 403, { message: "Resource not accessible" });
    const public_ = (h) => ({ id: h.id, events: h.events, active: true, config: { url: h.config.url } });
    if (req.method === "GET") return send(res, 200, repo.hooks.map(public_));
    const found = repo.hooks.find((h) => String(h.id) === route[1]);
    if (req.method === "DELETE") {
      if (!found) return send(res, 404, { message: "Not Found" });
      repo.hooks.splice(repo.hooks.indexOf(found), 1);
      res.writeHead(204);
      return res.end();
    }
    const input = JSON.parse(await readBody(req));
    if (req.method === "POST") {
      const hook = { id: ++nextId, events: input.events, config: input.config };
      repo.hooks.push(hook);
      return send(res, 201, public_(hook));
    }
    if (req.method === "PATCH" && found) {
      Object.assign(found, { events: input.events, config: input.config });
      return send(res, 200, public_(found));
    }
    return send(res, 404, { message: "Not Found" });
  }
  if (req.method !== "GET") return send(res, 404, { message: "Not Found" });
  if (route[0] === "pulls" && route.length === 1) {
    const state = url.searchParams.get("state") ?? "open";
    return send(res, 200, Object.values(repo.pulls).filter((p) => state === "all" || p.state === state));
  }
  if (route[0] === "pulls" && route.length === 2 && repo.pulls[route[1]]) return send(res, 200, repo.pulls[route[1]]);
  if (route[0] === "pulls" && (route[1] === "comments" || route[2] === "reviews")) return send(res, 200, []);
  if (route[0] === "issues") return send(res, 200, []);
  if (route[0] === "branches") {
    if (route.length === 1) return send(res, 200, Object.keys(repo.branches).map(branch));
    const n = route.slice(1).join("/");
    return repo.branches[n] ? send(res, 200, branch(n)) : send(res, 404, { message: "Branch not found" });
  }
  if (route[0] === "commits" && ["check-runs", "check-suites", "status"].includes(route[2])) {
    return send(res, 200, commitView(repo.commits[route[1]], route[2], route[1], html));
  }
  if (rest === "actions/runs") {
    const sha = url.searchParams.get("head_sha");
    const runs = Object.entries(repo.commits)
      .filter(([s]) => !sha || s === sha)
      .flatMap(([s, commit]) =>
        commit.checks.map((c) => ({
          id: c.id,
          name: c.workflow,
          status: c.status,
          conclusion: c.status === "completed" ? c.conclusion : null,
          run_attempt: c.attempt,
          check_suite_id: c.id,
          head_sha: s,
          html_url: html,
          updated_at: c.at,
        })),
      );
    return send(res, 200, { total_count: runs.length, workflow_runs: runs });
  }
  return send(res, 404, { message: "Not Found" });
}

// Sends a signed webhook, only to a local address.
async function deliver({ url, secret, event, payload }) {
  const to = new URL(url);
  if (to.protocol !== "http:" || ![HOST, "localhost"].includes(to.hostname)) throw new Error("only local URLs");
  const body = JSON.stringify(payload ?? {});
  const reply = await fetch(to, {
    method: "POST",
    redirect: "error",
    headers: {
      "content-type": "application/json",
      "x-github-event": event,
      "x-github-delivery": randomBytes(16).toString("hex"),
      "x-hub-signature-256": `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`,
    },
    body,
  });
  return { status: reply.status };
}

// ---- Worker proxy ----

// Splits /workers/<script>/<rest> and boots the script.
async function target(rawURL) {
  const match = /^\/workers\/([^/?]+)(\/[^?]*)?(\?.*)?$/.exec(rawURL);
  if (!match) return { status: 404 };
  if (flags.offline) return { status: 503 };
  const [, name, path = "/", query = ""] = match;
  if (!getScript(name)?.published) return { status: 404 };
  const url = await (await start(name)).ready;
  return { host: url.hostname, port: Number(url.port), path: path + query };
}

async function proxy(req, res) {
  const to = await target(req.url);
  if (to.status) return send(res, to.status, { error: to.status === 503 ? "unavailable" : "not_found" });
  const upstream = httpRequest(
    { host: to.host, port: to.port, path: to.path, method: req.method, headers: req.headers },
    (reply) => {
      res.writeHead(reply.statusCode, reply.headers);
      reply.pipe(res);
    },
  );
  upstream.on("error", () => (res.headersSent ? res.destroy() : send(res, 502, { error: "bad_gateway" })));
  req.pipe(upstream);
}

// WebSocket: replay the handshake over a raw connection and pipe both ways.
async function upgrade(req, socket, head) {
  socket.on("error", () => socket.destroy());
  const to = localHost(req) ? await target(req.url) : { status: 403 };
  if (to.status) return socket.end(`HTTP/1.1 ${to.status} Error\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
  const upstream = connect(to.port, to.host, () => {
    let handshake = `${req.method} ${to.path} HTTP/1.1\r\n`;
    for (let i = 0; i < req.rawHeaders.length; i += 2) handshake += `${req.rawHeaders[i]}: ${req.rawHeaders[i + 1]}\r\n`;
    upstream.write(`${handshake}\r\n`);
    upstream.write(head);
    socket.pipe(upstream).pipe(socket);
  });
  sockets.add(socket);
  upstream.on("error", () => socket.destroy());
  upstream.on("close", () => socket.destroy());
  socket.on("close", () => {
    sockets.delete(socket);
    upstream.destroy();
  });
}

// ---- server ----

// Rejects DNS rebinding.
const localHost = (req) => [`${HOST}:${port}`, `localhost:${port}`].includes(req.headers.host);

async function handle(req, res) {
  if (!localHost(req)) return send(res, 403, { error: "forbidden" });
  if (req.url.startsWith("/workers/")) return proxy(req, res);
  const url = new URL(req.url, `http://${HOST}:${port}`);
  if (url.pathname.startsWith("/oauth2/")) return oauth(req, res, url);
  if (url.pathname.startsWith("/client/v4/")) return api(req, res, url);
  if (url.pathname.startsWith("/github/")) return github(req, res, url);
  if (url.pathname === "/control" || url.pathname.startsWith("/control/")) return control(req, res, url);
  return send(res, 404, { error: "not_found" });
}

const server = createServer((req, res) => {
  handle(req, res).catch((error) => {
    console.error(`${req.method} ${req.url.split("?")[0]}: ${error.name}`);
    if (res.headersSent) res.destroy();
    else send(res, 500, { error: "internal" });
  });
});
server.on("upgrade", (req, socket, head) => {
  upgrade(req, socket, head).catch(() => socket.destroy());
});
server.on("error", (error) => exit(`no se pudo escuchar en ${HOST}:${port}: ${error.code}`));
server.listen(port, HOST, () => console.log(`relay-dev (simulación) en http://${HOST}:${port} · datos en ${data}`));

let closing = false;
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, async () => {
    if (closing) return;
    closing = true;
    server.close();
    server.closeAllConnections();
    for (const socket of sockets) socket.destroy();
    await Promise.all([...running.keys()].map(stop));
    process.exit(0);
  });
}
