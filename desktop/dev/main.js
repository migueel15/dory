// Dory Dev desktop launcher: shows the list of development worktrees across
// paired nodes, proxies hub calls through the core WebSocket tunnel, downloads
// and validates each worktree's desktop/ bundle, and runs it in a child Electron.
const { app, BrowserWindow, ipcMain } = require("electron");
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");

const { extractTarGzSafe, sha256Hex } = require("./archive");
const { NodeStore } = require("./store");
const { connectPinnedTls, pairProof, startLocalTunnel } = require("./tunnel");

const HUB_PORT = 7730;
const KEEPALIVE_INTERVAL_MS = 60_000;

const profileDir = path.join(os.homedir(), ".dory", "desktop-dev-list");
const cacheDir = path.join(os.homedir(), ".dory", "desktop-dev-cache");
const iconPath = path.join(__dirname, "..", "build", "icon-dev.png");
const listHtmlPath = path.join(__dirname, "..", "..", "devapp", "public", "index.html");

app.setName("Dory Dev");
if (process.platform === "linux") app.commandLine.appendSwitch("class", "Dory Dev");
if (process.platform === "win32") app.setAppUserModelId("net.dorlab.dory.dev");

fs.mkdirSync(profileDir, { recursive: true, mode: 0o700 });
app.setPath("userData", profileDir);

const store = new NodeStore(path.join(profileDir, "nodes.json"));
const hubTunnels = new Map(); // key `${nodeId}:${threadId}` -> { port, close }
const openWindows = new Map(); // worktreeId -> { child, tunnel, timer, nodeId, threadId }
let mainWin = null;

function emitProgress(event) {
  if (mainWin && !mainWin.isDestroyed()) {
    mainWin.webContents.send("dev:progress", event);
  }
}

function pinnedRequest({ address, pin, token, method = "GET", reqPath, body }) {
  return new Promise((resolve, reject) => {
    connectPinnedTls({ address, pin })
      .then(({ socket, pin: seenPin }) => {
        const payload = body !== undefined ? Buffer.from(JSON.stringify(body), "utf8") : null;
        const headers = [
          `${method} ${reqPath} HTTP/1.1`,
          `Host: ${address}`,
          `Connection: close`,
        ];
        if (token) headers.push(`Authorization: Bearer ${token}`);
        if (payload) {
          headers.push(`Content-Type: application/json`);
          headers.push(`Content-Length: ${payload.length}`);
        }
        socket.write(`${headers.join("\r\n")}\r\n\r\n`);
        if (payload) socket.write(payload);

        const chunks = [];
        socket.on("data", (c) => chunks.push(c));
        socket.on("error", reject);
        socket.on("end", () => {
          const raw = Buffer.concat(chunks);
          const sep = raw.indexOf("\r\n\r\n");
          if (sep === -1) return reject(new Error("Respuesta HTTP incompleta del nodo"));
          const headText = raw.subarray(0, sep).toString("latin1");
          const bodyBuf = raw.subarray(sep + 4);
          const lines = headText.split("\r\n");
          const statusMatch = (lines[0] || "").match(/\s(\d{3})\b/);
          const status = statusMatch ? Number(statusMatch[1]) : 0;
          resolve({ status, body: bodyBuf, pin: seenPin });
        });
      })
      .catch(reject);
  });
}

async function getHubTunnel(node, threadId) {
  const key = `${node.id}:${threadId}`;
  const existing = hubTunnels.get(key);
  if (existing) return existing;
  const tunnel = await startLocalTunnel({
    address: node.address,
    pin: node.pin,
    token: node.token,
    threadId,
    remotePort: HUB_PORT,
  });
  hubTunnels.set(key, tunnel);
  return tunnel;
}

function hubHttpRequest({ localPort, method = "GET", reqPath, body, rawBinary = false }) {
  return new Promise((resolve, reject) => {
    const payload = body !== undefined && body !== null ? Buffer.from(JSON.stringify(body), "utf8") : null;
    const headers = {
      "X-Dory-Dev": "1",
      Host: "127.0.0.1",
    };
    if (payload) {
      headers["Content-Type"] = "application/json";
      headers["Content-Length"] = payload.length;
    }
    const req = http.request({ host: "127.0.0.1", port: localPort, method, path: reqPath, headers }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => {
        const buf = Buffer.concat(chunks);
        if (rawBinary) {
          resolve({ status: res.statusCode || 0, headers: res.headers, body: buf });
          return;
        }
        const text = buf.toString("utf8");
        let parsed = text;
        if ((res.headers["content-type"] || "").includes("application/json")) {
          try { parsed = text ? JSON.parse(text) : null; } catch {}
        } else if (!text) {
          parsed = null;
        }
        resolve({ status: res.statusCode || 0, headers: res.headers, body: parsed });
      });
    });
    req.on("error", reject);
    if (payload) req.write(payload);
    req.end();
  });
}

async function withPairedNode(fn) {
  const all = store.list();
  if (all.length === 0) throw new Error("No hay ningún nodo emparejado");
  const active = all.find((n) => n.active) || all[0];
  const candidates = [active, ...all.filter((n) => n.id !== active.id)];
  let lastErr;
  for (const node of candidates) {
    try {
      const out = await fn(node);
      // Keep using the node that answered.
      if (node.id !== active.id) store.upsert({ ...node, active: true });
      return out;
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr || new Error("No se pudo conectar con ningún nodo emparejado");
}

async function callHub({ threadId, method, reqPath, body, rawBinary = false }) {
  return withPairedNode(async (node) => {
    const tunnel = await getHubTunnel(node, threadId);
    return hubHttpRequest({ localPort: tunnel.port, method, reqPath, body, rawBinary });
  });
}

ipcMain.handle("dev:nodes", () => store.listPublic());

ipcMain.handle("dev:pair", async (_e, req) => {
  const address = String(req?.address || "").trim();
  const code = String(req?.code || "").trim();
  if (!address || !code) throw new Error("Dirección y código son obligatorios");

  const res = await pinnedRequest({
    address,
    pin: null,
    method: "POST",
    reqPath: "/device/v1/pair",
    body: { code, name: os.hostname() || "Escritorio" },
  });
  let out;
  try { out = JSON.parse(res.body.toString("utf8")); } catch {
    throw new Error("Respuesta de emparejamiento inválida");
  }
  if (res.status < 200 || res.status >= 300) {
    throw new Error((out && out.error && out.error.message) || "No se pudo emparejar el nodo");
  }
  if (out.pin !== res.pin || out.proof !== pairProof(code, res.pin)) {
    throw new Error("El nodo no demostró conocer el código: puede haber alguien en medio");
  }
  return store.upsert({
    id: out.node_id,
    name: out.name || address,
    address,
    pin: res.pin,
    token: out.token,
    active: true,
  });
});

ipcMain.handle("dev:forget", (_e, req) => {
  const id = String(req?.id || "");
  store.remove(id);
  for (const [key, tunnel] of hubTunnels.entries()) {
    if (key.startsWith(`${id}:`)) {
      tunnel.close().catch(() => {});
      hubTunnels.delete(key);
    }
  }
});

ipcMain.handle("dev:api", async (_e, req) => {
  const reqPath = String(req?.path || "");
  const res = await withPairedNode((node) =>
    pinnedRequest({ address: node.address, pin: node.pin, token: node.token, method: "GET", reqPath }));
  const text = res.body.toString("utf8");
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch {}
  if (res.status < 200 || res.status >= 300) {
    throw new Error((data && data.error && data.error.message) || `Error del nodo (${res.status})`);
  }
  return data;
});

ipcMain.handle("dev:hub", async (_e, req) => {
  const res = await callHub({
    threadId: req?.threadId,
    method: req?.method || "GET",
    reqPath: req?.path || "/",
    body: req?.body,
  });
  return { status: res.status, body: res.body };
});

ipcMain.handle("dev:installed", () => ({ dev: app.getVersion(), trial: null }));

ipcMain.handle("dev:open", async (_e, req) => {
  const nodeId = String(req?.nodeId || "");
  const threadId = String(req?.threadId || "");
  const worktreeId = String(req?.worktree || "");
  const title = String(req?.title || worktreeId || "Dory (dev)");

  const listRes = await callHub({
    threadId,
    method: "GET",
    reqPath: "/v1/worktrees",
  });
  const worktrees = listRes.body && Array.isArray(listRes.body.worktrees) ? listRes.body.worktrees : [];
  const wt = worktrees.find((w) => w.id === worktreeId) || null;
  if (!wt || wt.status !== "ready" || !wt.core_port) {
    throw new Error("El entorno no está listo todavía");
  }

  emitProgress({ worktreeId: wt.id, phase: "download", percent: 20, message: "Descargando desktop..." });
  const tarRes = await callHub({
    threadId,
    method: "GET",
    reqPath: `/v1/worktrees/${encodeURIComponent(wt.id)}/desktop.tar.gz`,
    rawBinary: true,
  });
  if (tarRes.status !== 200) {
    throw new Error("No se pudo descargar desktop.tar.gz del hub");
  }

  const hash = sha256Hex(tarRes.body);
  const etag = String(tarRes.headers.etag || "").replace(/^"|"$/g, "");
  if (etag && etag !== hash) {
    throw new Error("La firma SHA-256 del archivo descargado no coincide");
  }

  const destDir = path.join(cacheDir, hash);
  if (!fs.existsSync(path.join(destDir, "main.js"))) {
    emitProgress({ worktreeId: wt.id, phase: "install", percent: 60, message: "Extrayendo desktop..." });
    const tmpDir = `${destDir}.${process.pid}.tmp`;
    fs.rmSync(tmpDir, { recursive: true, force: true });
    try {
      extractTarGzSafe(tarRes.body, tmpDir);
      fs.mkdirSync(cacheDir, { recursive: true });
      fs.renameSync(tmpDir, destDir);
    } catch (err) {
      fs.rmSync(tmpDir, { recursive: true, force: true });
      emitProgress({ worktreeId: wt.id, phase: "error", percent: 0, message: err.message });
      throw err;
    }
  }

  // The bundle ships without dependencies: lend it the ones of this checkout.
  const modules = path.join(destDir, "node_modules");
  if (!fs.existsSync(modules)) {
    fs.rmSync(modules, { force: true });
    fs.symlinkSync(path.join(__dirname, "..", "node_modules"), modules, "junction");
  }

  const prev = openWindows.get(wt.id);
  if (prev) {
    try { prev.child.kill(); } catch {}
    clearInterval(prev.timer);
    await prev.tunnel.close().catch(() => {});
    openWindows.delete(wt.id);
  }

  const coreTunnel = await withPairedNode((node) => startLocalTunnel({
    address: node.address,
    pin: node.pin,
    token: node.token,
    threadId,
    remotePort: wt.core_port,
  }));

  const wtProfile = path.join(os.homedir(), ".dory", `desktop-dev-${wt.id}`);
  emitProgress({ worktreeId: wt.id, phase: "open", percent: 90, message: "Abriendo ventana..." });
  const child = spawn(process.execPath, [destDir], {
    env: {
      ...process.env,
      DORY_DESKTOP_URL: `http://127.0.0.1:${coreTunnel.port}`,
      DORY_DESKTOP_PROFILE: wtProfile,
      DORY_DESKTOP_NAME: title,
    },
    stdio: "ignore",
  });

  const sendKeepalive = () => {
    callHub({
      threadId,
      method: "POST",
      reqPath: `/v1/worktrees/${encodeURIComponent(wt.id)}/keepalive`,
    }).catch(() => {});
  };
  sendKeepalive();
  const timer = setInterval(sendKeepalive, KEEPALIVE_INTERVAL_MS);

  openWindows.set(wt.id, { child, tunnel: coreTunnel, timer, nodeId, threadId });
  child.once("exit", () => {
    clearInterval(timer);
    coreTunnel.close().catch(() => {});
    if (openWindows.get(wt.id)?.child === child) {
      openWindows.delete(wt.id);
    }
    if (!mainWin && openWindows.size === 0) app.quit();
  });

  emitProgress({ worktreeId: wt.id, phase: "open", percent: 100, message: "Entorno abierto" });
});

function createWindow() {
  mainWin = new BrowserWindow({
    width: 980,
    height: 700,
    minWidth: 420,
    minHeight: 480,
    title: "Dory Dev",
    backgroundColor: "#0f0f11",
    autoHideMenuBar: true,
    icon: iconPath,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      sandbox: true,
    },
  });
  mainWin.loadFile(listHtmlPath);
  mainWin.on("closed", () => { mainWin = null; });
}

app.whenReady().then(() => {
  if (process.platform === "darwin" && app.dock) app.dock.setIcon(iconPath);
  createWindow();
});

app.on("before-quit", () => {
  for (const entry of openWindows.values()) {
    clearInterval(entry.timer);
    try { entry.child.kill(); } catch {}
    entry.tunnel.close().catch(() => {});
  }
  openWindows.clear();
  for (const tunnel of hubTunnels.values()) {
    tunnel.close().catch(() => {});
  }
  hubTunnels.clear();
});

// Closing the list keeps the launcher alive for the open environments: it
// carries their tunnels and keepalives.
app.on("window-all-closed", () => {
  if (openWindows.size === 0) app.quit();
});
