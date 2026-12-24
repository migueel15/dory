// Reads what the user pastes to add an MCP server: a URL, a command line or
// the JSON configuration of another client.
import { isLocal } from "./connector-routing.js";

export const stdioURL = "stdio://localhost";
export const maxImportSize = 1024 * 1024;

export type Stdio = { command: string; args?: string[]; env?: Record<string, string> };
export type Candidate = { stdio?: Stdio; icon?: string; name: string; url?: string; token?: string; reason?: string };
export type Pasted =
  | { kind: "url"; url: string }
  | { kind: "command"; command: string }
  | { kind: "json"; count: number };

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

export function slugify(raw: string): string {
  return raw
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

export function imageSource(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length > 128 * 1024) return;
  if (/^data:image\/(png|jpeg|webp|svg\+xml);base64,[A-Za-z0-9+/]+=*$/.test(value)) return value;
  if (!value.startsWith("https://")) return;
  try {
    const url = new URL(value);
    if (!url.username && !url.password && !url.search && !url.hash && !isLocal(value)) return value;
  } catch { return; }
}

export function parseCandidate([name, value]: [string, unknown]): Candidate {
  const entry = value as Record<string, unknown> | null;
  if (isObject(entry) && "command" in entry) {
    // OpenCode writes the command and its arguments as one list.
    const [command, args, env] = Array.isArray(entry.command)
      ? [entry.command[0], entry.command.slice(1), entry.environment] : [entry.command, entry.args, entry.env];
    if (!slugify(name) || typeof command !== "string" || !command.trim() ||
        (args !== undefined && (!Array.isArray(args) || args.some(a => typeof a !== "string"))) ||
        (env !== undefined && (!isObject(env) || Object.values(env).some(v => typeof v !== "string")))) {
      return { name, reason: "Revisa command, args y env" };
    }
    return { name, url: stdioURL, stdio: { command, args, env } as Stdio };
  }
  if (!isObject(entry) || !slugify(name)) return { name, reason: "Entrada incompleta" };
  const raw = entry.serverUrl ?? entry.url;
  if (typeof raw !== "string" || raw.includes("$")) return { name, reason: "Falta una URL fija" };
  let url: URL;
  try { url = new URL(raw); } catch { return { name, reason: "URL no válida" }; }
  if (!/^https?:$/.test(url.protocol) || url.username || url.password || url.search || url.hash) {
    return { name, reason: "Se necesita una URL HTTP sin credenciales ni parámetros" };
  }
  if (entry.type === "sse" || entry.env || entry.oauth || entry.auth || entry.http_headers || entry.bearerToken) {
    return { name, reason: "Requiere configuración manual" };
  }
  const headers = Object.entries(entry.headers ?? {});
  if (!headers.length) return { name, url: url.href };
  const [key, auth] = headers[0];
  const token = typeof auth === "string" && /^Bearer [a-z0-9._~+/-]+=*$/i.test(auth) ? auth.slice(7) : "";
  if (headers.length !== 1 || key.toLowerCase() !== "authorization" || !token) {
    return { name, reason: "Cabeceras no compatibles" };
  }
  if (url.protocol !== "https:" && !isLocal(url.href)) return { name, reason: "El token requiere HTTPS" };
  return { name, url: url.href, token };
}

const isServer = (v: unknown) => isObject(v) &&
  (Array.isArray(v.command) || ["command", "url", "serverUrl"].some(k => typeof v[k] === "string"));

// parseServers accepts the usual shapes: mcpServers (Claude, Cursor,
// Antigravity), servers (VS Code), mcp (OpenCode), the bare map of servers, and a fragment
// copied without its outer braces. It throws when there is no server.
export function parseServers(text: string): Candidate[] {
  let root: unknown;
  try { root = JSON.parse(text); }
  catch (e) {
    if (!text.trim().startsWith('"')) throw e;
    root = JSON.parse(`{${text.trim().replace(/,$/, "")}}`);
  }
  if (!isObject(root)) throw new Error("no servers");
  const servers = Object.values(root).every(isServer) ? root : root.mcpServers ?? root.servers ?? root.mcp;
  if (!isObject(servers) || !Object.keys(servers).length) throw new Error("no servers");
  return Object.entries(servers).map(([name, value]) => {
    const entry = isObject(value) ? value : {};
    const icons = Array.isArray(entry.icons) ? entry.icons as ({ src?: unknown } | null)[] : [];
    const icon = imageSource(entry.icon) ?? icons.map(i => imageSource(i?.src)).find(Boolean);
    return { ...parseCandidate([name, value]), icon };
  });
}

// classify tells what a pasted text is, so one box serves every way to add.
export function classify(raw: string): Pasted | undefined {
  const text = raw.trim();
  if (!text) return;
  if (/^[{["]/.test(text) && !/^"[^"]*"\s+[^:\s]/.test(text)) {
    try { return { kind: "json", count: parseServers(text).length }; }
    catch { return { kind: "json", count: 0 }; }
  }
  if (/^https?:\/\/\S+$/i.test(text)) return { kind: "url", url: text };
  const host = /^(localhost|127(?:\.\d{1,3}){3}|[\w-]+(?:\.[\w-]+)+)(:\d+)?(\/\S*)?$/i.exec(text);
  const local = host && isLocal(`http://${host[1]}`);
  if (host && (local || host[2] || host[3])) return { kind: "url", url: `${local ? "http" : "https"}://${text}` };
  return { kind: "command", command: text };
}

// splitCommand splits a command line into words, honouring quotes. It returns
// undefined while a quote is still open.
export function splitCommand(line: string): string[] | undefined {
  const words: string[] = [];
  let word = "", quote = "", started = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quote) {
      if (ch === quote) quote = "";
      else if (ch === "\\" && quote === '"' && /["\\]/.test(line[i + 1] ?? "")) word += line[++i];
      else word += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      started = true;
    } else if (/\s/.test(ch)) {
      if (started) words.push(word);
      word = "";
      started = false;
    } else {
      // A backslash only escapes blanks and quotes, so Windows paths survive.
      word += ch === "\\" && /[\s"']/.test(line[i + 1] ?? "") ? line[++i] : ch;
      started = true;
    }
  }
  if (quote) return;
  if (started) words.push(word);
  return words;
}

// quoteArg writes one word back so that splitCommand reads it unchanged.
export const quoteArg = (word: string) =>
  word && !/[\s"'\\]/.test(word) ? word : `"${word.replace(/(["\\])/g, "\\$1")}"`;

const title = (raw: string) => raw.charAt(0).toUpperCase() + raw.slice(1);

export function nameFromURL(raw: string): string {
  try {
    const url = new URL(raw);
    if (isLocal(raw)) return url.port ? `Local ${url.port}` : "Local";
    const parts = url.hostname.split(".").filter(p => !["www", "mcp", "api"].includes(p));
    return title(parts.length > 1 ? parts[parts.length - 2] : parts[0] ?? "");
  } catch { return ""; }
}

export function nameFromCommand(words: string[]): string {
  const rest = words.slice(1).filter(w => !w.startsWith("-") && !["run", "exec", "dlx", "x", "tool"].includes(w));
  const pick = rest.find(w => /mcp|server/i.test(w)) ?? rest[0] ?? words[0] ?? "";
  const base = pick.replace(/^@([^/]+)\/(mcp|server|mcp-server)(@.*)?$/, "$1").replace(/(.)[@:][^/]*$/, "$1").split(/[/\\]/).pop() ?? "";
  const short = base.replace(/\.(py|js|ts|mjs|sh|exe)$/i, "").replace(/^(mcp-server-|server-|mcp-)/, "").replace(/(-mcp-server|-server|-mcp)$/, "");
  return title(short || base);
}

const plain = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();

// matches is true when every word of the query appears in some field.
export function matches(query: string, ...fields: (string | undefined)[]): boolean {
  const text = plain(fields.filter(Boolean).join(" "));
  return plain(query).split(/\s+/).every(word => text.includes(word));
}
