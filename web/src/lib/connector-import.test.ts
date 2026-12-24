// @ts-nocheck -- node:test without @types/node
import { test } from "node:test";
import assert from "node:assert/strict";
import { classify, matches, nameFromCommand, nameFromURL, parseServers, quoteArg, splitCommand, stdioURL } from "./connector-import.js";

test("parseServers reads the shapes used by other clients", () => {
  const http = { url: "https://mcp.example.com/mcp" };
  for (const text of [
    JSON.stringify({ mcpServers: { demo: http } }),
    JSON.stringify({ servers: { demo: { type: "http", ...http } } }),
    JSON.stringify({ demo: http }),
    `"demo": ${JSON.stringify(http)},`,
  ]) assert.deepEqual(parseServers(text).map(s => [s.name, s.url, s.reason]), [["demo", http.url, undefined]]);
  const [open] = parseServers(JSON.stringify({ mcp: { demo: { type: "local", command: ["npx", "-y", "pkg"], environment: { KEY: "v" } } } }));
  assert.deepEqual(open.stdio, { command: "npx", args: ["-y", "pkg"], env: { KEY: "v" } });
  const [named] = parseServers(JSON.stringify({ servers: { command: "npx" } }));
  assert.equal(named.name, "servers");
  for (const text of ["{}", "[]", '{"mcpServers":{}}', '{"theme":"dark"}', "{"]) assert.throws(() => parseServers(text));
});

test("parseServers keeps commands and rejects what it cannot import", () => {
  const rows = parseServers(JSON.stringify({ mcpServers: {
    local: { command: "npx", args: ["-y", "pkg"], env: { KEY: "v" } },
    token: { url: "https://a.example/mcp", headers: { Authorization: "Bearer abc" } },
    insecure: { url: "http://a.example/mcp", headers: { Authorization: "Bearer abc" } },
    vars: { url: "https://${HOST}/mcp" },
    bad: { command: "npx", args: [1] },
    empty: null,
  } }));
  assert.deepEqual(rows[0].stdio, { command: "npx", args: ["-y", "pkg"], env: { KEY: "v" } });
  assert.equal(rows[0].url, stdioURL);
  assert.equal(rows[1].token, "abc");
  assert.ok(rows.slice(2).every(r => r.reason && !r.url));
});

test("classify tells URLs, commands and JSON apart", () => {
  assert.equal(classify("  "), undefined);
  assert.deepEqual(classify(" https://mcp.notion.com/mcp "), { kind: "url", url: "https://mcp.notion.com/mcp" });
  assert.deepEqual(classify("localhost:3000/mcp"), { kind: "url", url: "http://localhost:3000/mcp" });
  assert.deepEqual(classify("mcp.notion.com/mcp"), { kind: "url", url: "https://mcp.notion.com/mcp" });
  for (const command of ["npx -y pkg", "server.py", "/usr/bin/server", '"/opt/my app/run" --stdio']) {
    assert.deepEqual(classify(command), { kind: "command", command });
  }
  assert.deepEqual(classify('{"mcpServers":{"a":{"command":"x"},"b":{"command":"y"}}}'), { kind: "json", count: 2 });
  assert.deepEqual(classify('{"mcpServers":'), { kind: "json", count: 0 });
});

test("splitCommand honours quotes and round-trips", () => {
  assert.deepEqual(splitCommand(`npx  -y "my pkg" --x='a "b"' ""`), ["npx", "-y", "my pkg", `--x=a "b"`, ""]);
  assert.deepEqual(splitCommand("C:\\tools\\mcp.exe a\\ b"), ["C:\\tools\\mcp.exe", "a b"]);
  assert.equal(splitCommand('npx "open'), undefined);
  assert.deepEqual(splitCommand("  "), []);
  const words = ["cmd", "", "a b", `q"uo'te`, "back\\slash", "back\\ blank", "--k=v"];
  assert.deepEqual(splitCommand(words.map(quoteArg).join(" ")), words);
});

test("names are suggested from the address or the package", () => {
  assert.equal(nameFromURL("https://mcp.notion.com/mcp"), "Notion");
  assert.equal(nameFromURL("http://127.0.0.1:3845/mcp"), "Local 3845");
  assert.equal(nameFromURL("nope"), "");
  for (const [command, name] of [
    ["npx -y @modelcontextprotocol/server-github", "Github"], ["npx -y @playwright/mcp@latest", "Playwright"],
    ["uvx mcp-server-fetch", "Fetch"], ["docker run -i --rm mcp/postgres:1", "Postgres"], ["/opt/weather.py", "Weather"],
  ]) assert.equal(nameFromCommand(splitCommand(command)), name);
});

test("matches needs every word and ignores accents", () => {
  assert.equal(matches("codigo notion", "Notion", "Código"), true);
  assert.equal(matches("notion linear", "Notion"), false);
  assert.equal(matches("", "x"), true);
});
