// Dory desktop: a window over the core of this machine. The app runs the core
// it ships as its child and lives in the tray, so threads keep running with
// the window closed; quitting from the tray stops both (ADR-029).
const { app, powerMonitor, Notification, BrowserWindow, WebContentsView, ipcMain, shell, Menu, Tray, nativeImage, dialog, session, clipboard, screen } = require("electron");
const net = require("node:net");
const { execFile, spawn } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { autoUpdater } = require("electron-updater");
const { DEFAULTS, loadWindowState, trackWindowState } = require("./window-state");

// Chromium names its audio streams "Chromium input" for PulseAudio and
// PipeWire. The audio service inherits this environment, so the dictation
// microphone shows up as Dory in wpctl and similar tools.
if (process.platform === "linux") {
  const props = "application.name=Dory application.icon_name=dory media.name=Dory";
  process.env.PULSE_PROP = process.env.PULSE_PROP ? `${process.env.PULSE_PROP} ${props}` : props;
}
// Apps opened from Finder inherit a reduced PATH; keep the existing entries
// first and append these folders at the end.
if (process.platform === "darwin") {
  const dirs = (process.env.PATH || "/usr/bin:/bin:/usr/sbin:/sbin").split(":");
  for (const dir of [path.join(os.homedir(), ".local", "bin"), "/opt/homebrew/bin", "/opt/homebrew/sbin", "/usr/local/bin", "/usr/local/sbin"]) {
    if (!dirs.includes(dir)) dirs.push(dir);
  }
  process.env.PATH = dirs.join(":");
}
// DORY_DESKTOP_URL opens the window over another core, such as the dev
// server, with its own profile and without touching the installed core.
const devURL = process.env.DORY_DESKTOP_URL;
// DORY_DESKTOP_PROFILE and DORY_DESKTOP_NAME are honored only with DORY_DESKTOP_URL.
const devProfile = devURL && process.env.DORY_DESKTOP_PROFILE ? process.env.DORY_DESKTOP_PROFILE : "";
const devName = devURL && process.env.DORY_DESKTOP_NAME ? process.env.DORY_DESKTOP_NAME : "";
// The dev window shows a yellow icon so it is not mistaken for the installed app.
const iconPath = path.join(__dirname, "build", devURL ? "icon-dev.png" : "icon.png");
if (devURL) {
  app.setName("Dory Dev");
  if (process.platform === "linux") app.commandLine.appendSwitch("class", "Dory Dev");
}
if (process.platform === "win32") app.setAppUserModelId(devURL ? "net.dorlab.dory.dev" : "net.dorlab.dory");
const profile = devProfile || path.join(os.homedir(), ".dory", devURL ? "desktop-dev" : "desktop");
if (devURL || fs.existsSync(profile) || !fs.existsSync(path.join(app.getPath("userData"), "Local State"))) {
  fs.mkdirSync(profile, { recursive: true, mode: 0o700 });
  app.setPath("userData", profile);
}

const exe = process.platform === "win32" ? "dory.exe" : "dory";
const bundled = path.join(process.resourcesPath || "", "bin", exe);
// Where older versions installed the core as a user service; the app now
// leaves the dory CLI there on Linux and macOS.
const installed = process.platform === "win32"
  ? path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local"), "Dory", "bin", exe)
  : path.join(os.homedir(), ".local", "bin", exe);
const managed = path.join(profile, "core-managed");
const cliManaged = path.join(profile, "cli-managed");

// The core shipped with the app, or the one on PATH in a local build.
function doryBin() {
  return app.isPackaged && fs.existsSync(bundled) ? bundled : exe;
}

function run(bin, args, timeout = 60_000) {
  return new Promise((resolve, reject) => {
    execFile(bin, args, { timeout, windowsHide: true }, (err, stdout, stderr) => (err ? reject(new Error(stderr || err.message)) : resolve(stdout.trim())));
  });
}

// migrateCore removes the core older versions installed as a user service
// (ADR-029): the app runs its own core now. A core installed by other means,
// without the marker, is left alone.
async function migrateCore() {
  if (!fs.existsSync(managed)) return;
  if (fs.existsSync(installed)) {
    await run(installed, ["stop"]).catch(() => {});
    await run(installed, ["service", "uninstall"]).catch(() => {});
  }
  for (const f of [installed, `${installed}.old`, `${installed}.new`]) {
    try { fs.rmSync(f, { force: true }); } catch {}
  }
  try { fs.rmSync(managed, { force: true }); } catch {}
}

// installCLI leaves a copy of the dory command in ~/.local/bin on Linux and
// macOS (an AppImage mounts elsewhere each run). Copying it on macOS does not
// change the PATH of an external terminal. On Windows it adds the app's own
// folder to the user PATH.
async function installCLI() {
  if (!app.isPackaged || !fs.existsSync(bundled)) return;
  if (process.platform === "win32") {
    const dir = path.dirname(bundled);
    const ps = `$p=[Environment]::GetEnvironmentVariable('Path','User'); if (-not (($p -split ';') -contains '${dir}')) { [Environment]::SetEnvironmentVariable('Path', (($p.TrimEnd(';'), '${dir}') -join ';').TrimStart(';'), 'User') }`;
    await run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", ps]).catch(() => {});
    return;
  }
  if (fs.existsSync(installed) && !fs.existsSync(cliManaged)) return;
  if (fs.existsSync(installed) && (await run(installed, ["version"]).catch(() => "")) === (await run(bundled, ["version"]).catch(() => "-"))) return;
  fs.mkdirSync(path.dirname(installed), { recursive: true });
  const tmp = `${installed}.new`;
  fs.copyFileSync(bundled, tmp);
  fs.chmodSync(tmp, 0o755);
  fs.renameSync(tmp, installed);
  fs.writeFileSync(cliManaged, "");
}

async function healthy(url) {
  try {
    const res = await fetch(`${url}/api/health`, { signal: AbortSignal.timeout(1500) });
    return res.ok && (await res.json()).app === "dory";
  } catch {
    return false;
  }
}

// The core runs as a child of the app and stops when the app quits. When it
// ends on its own, by `dory restart` or a failure, the app starts it again.
let core;

// On Windows libuv starts a child without a console window only when it
// inherits no descriptor, so there the log goes through pipes: a descriptor
// would give the core a console of its own, which may show on screen.
function spawnCore() {
  const file = path.join(profile, "core.log");
  const piped = process.platform === "win32";
  const log = piped ? fs.createWriteStream(file, { flags: "a" }) : fs.openSync(file, "a");
  core = spawn(doryBin(), ["serve"], {
    env: { ...process.env, DORY_DESKTOP_CORE: "1" },
    stdio: piped ? ["ignore", "pipe", "pipe"] : ["ignore", log, log],
    windowsHide: true,
  });
  if (piped) {
    log.on("error", (err) => console.error("dory: core.log:", err.message));
    core.stdout.pipe(log, { end: false });
    core.stderr.pipe(log, { end: false });
    core.once("close", () => log.end());
  } else {
    fs.closeSync(log);
  }
  core.on("error", (err) => {
    core = undefined;
    console.error("dory: core:", err.message);
  });
  core.on("exit", () => {
    core = undefined;
    if (!quitting) setTimeout(() => startCore().catch(() => {}), 1000);
  });
}

// startCore uses a healthy core already on the port, such as a dev one, and
// otherwise starts the core of the app and waits for it.
// A core of another version, such as the one an update left behind, is
// stopped first so the app always runs the core it ships.
async function startCore(url = coreURL) {
  if (await healthy(url)) {
    if (core || !app.isPackaged) return;
    const mine = (await run(doryBin(), ["version"]).catch(() => "")).split(" ")[0];
    const running = await fetch(`${url}/api/health`).then((r) => r.json()).then((h) => h.version).catch(() => "");
    if (!mine || mine === running) return;
    await run(doryBin(), ["stop"]).catch(() => {});
  }
  spawnCore();
  for (let i = 0; i < 100; i++) {
    if (await healthy(url)) return;
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`el núcleo no arrancó; mira ${path.join(profile, "core.log")}`);
}

function killTree(child) {
  if (!child) return;
  if (process.platform === "win32" && child.pid) {
    execFile("taskkill", ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true }, () => {});
  } else {
    child.kill("SIGKILL");
  }
}

function stopCore() {
  if (!core) return;
  if (process.platform === "win32" && core.pid) {
    execFile("taskkill", ["/PID", String(core.pid), "/T", "/F"], { windowsHide: true }, () => {});
  } else {
    core.kill();
  }
}

// stopCoreAndWait ends the core and resolves once it has exited, killing it
// if it does not stop in time. On Windows kill() is TerminateProcess, which
// skips the cleanup of the core, so `dory stop` asks it to shut down first.
function stopCoreAndWait(timeout = 15_000) {
  if (!core) return Promise.resolve();
  const child = core;
  return new Promise((resolve) => {
    const timer = setTimeout(() => { killTree(child); resolve(); }, timeout);
    child.once("exit", () => { clearTimeout(timer); resolve(); });
    if (process.platform === "win32") {
      run(doryBin(), ["stop"], Math.min(10_000, timeout)).catch(() => {}).finally(() => {
        if (child.exitCode === null) killTree(child);
      });
    } else {
      child.kill();
    }
  });
}

let coreURL;
let win;
let windowState;
let opening;
let updatesStarted = false;
const hasWin = () => Boolean(win && !win.isDestroyed());
const windowStateFile = () => path.join(app.getPath("userData"), "window-state.json");

// The core downloads the desktop release of its channel when the mesh updates
// (ADR-016); the app installs it from there as soon as it lands and restarts.
async function followUpdates(url) {
  // The app is unsigned, so Squirrel would reject it with the core already stopped.
  if (process.platform === "darwin") return;
  if (!app.isPackaged || updatesStarted) return;
  updatesStarted = true;
  let dataDir;
  try {
    ({ data_dir: dataDir } = await (await fetch(`${url}/api/health`)).json());
    const token = fs.readFileSync(path.join(dataDir, "control.token"), "utf8").trim();
    autoUpdater.requestHeaders = { Authorization: `Bearer ${token}` };
  } catch {
    return;
  }
  autoUpdater.setFeedURL({ provider: "generic", url: `${url}/api/mesh/desktop` });
  autoUpdater.allowPrerelease = true;
  autoUpdater.autoInstallOnAppQuit = true;
  // The new app starts as soon as it is installed, so the old core must be
  // gone first: otherwise the new app finds it on the port and keeps it.
  const sendUpdate = (payload) => { if (win && !win.isDestroyed()) win.webContents.send("update:progress", payload); };
  autoUpdater.on("download-progress", (p) => {
    sendUpdate({ phase: "verify", percent: Math.round(p.percent || 0), transferred: p.transferred || 0, total: p.total || 0 });
  });
  autoUpdater.on("update-downloaded", async () => {
    sendUpdate({ phase: "restart", percent: 100 });
    windowState?.flush();
    quitting = true;
    await stopCoreAndWait();
    autoUpdater.quitAndInstall(true, true);
  });
  autoUpdater.on("error", () => {});
  const check = () => autoUpdater.checkForUpdates().catch(() => {});
  check();
  // The core moves the finished download into updates/desktop in one rename:
  // install as soon as it lands instead of polling.
  const updates = path.join(dataDir, "updates");
  fs.mkdirSync(updates, { recursive: true });
  let pending;
  fs.watch(updates, (_, name) => {
    if (name !== "desktop") return;
    clearTimeout(pending);
    pending = setTimeout(check, 500);
  });
}

function attachContextMenu(wc) {
  wc.on("context-menu", (_e, params) => {
    const items = [];
    const { editFlags, isEditable, selectionText, linkURL } = params;

    if (isEditable) {
      items.push(
        { label: "Deshacer", role: "undo", enabled: editFlags.canUndo },
        { label: "Rehacer", role: "redo", enabled: editFlags.canRedo },
        { type: "separator" },
        { label: "Cortar", role: "cut", enabled: editFlags.canCut },
        { label: "Copiar", role: "copy", enabled: editFlags.canCopy },
        { label: "Pegar", role: "paste", enabled: editFlags.canPaste },
        { type: "separator" },
        { label: "Seleccionar todo", role: "selectAll", enabled: editFlags.canSelectAll },
      );
    } else if (selectionText && selectionText.trim()) {
      items.push({ label: "Copiar", role: "copy", enabled: editFlags.canCopy });
    }

    if (linkURL) {
      if (items.length) items.push({ type: "separator" });
      items.push({ label: "Copiar enlace", click: () => clipboard.writeText(linkURL) });
    }

    if (!items.length) return;
    Menu.buildFromTemplate(items).popup({ window: BrowserWindow.fromWebContents(wc) || win });
  });
}

function open({ show: showWindow = !hidden } = {}) {
  if (opening) return opening;
  opening = (async () => {
    if (!devURL) {
      await migrateCore().catch((err) => console.error("dory: migrate core:", err.message));
      installCLI().catch((err) => console.error("dory: install cli:", err.message));
    }
    const url = devURL || await run(doryBin(), ["url"]).catch(() => "http://127.0.0.1:7700");
    coreURL = url;
    if (!devURL) await startCore(url);
    const initialState = loadWindowState(windowStateFile(), screen.getAllDisplays());
    win = new BrowserWindow({
      ...initialState.bounds, minWidth: DEFAULTS.minWidth, minHeight: DEFAULTS.minHeight, show: showWindow,
      title: devName || (devURL ? "Dory (dev)" : "Dory"), backgroundColor: "#0f0f11", autoHideMenuBar: true,
      icon: iconPath,
      webPreferences: { preload: path.join(__dirname, "preload.js"), contextIsolation: true, sandbox: true },
    });
    windowState = trackWindowState(win, windowStateFile(), { show: showWindow, initialState });
    attachContextMenu(win.webContents);
    // Links to other sites open in the system browser.
    const appOrigin = new URL(url).origin;
    const isInternal = (target) => {
      try { return new URL(target).origin === appOrigin; } catch { return false; }
    };
    const openExternalSafe = (target) => {
      try {
        const { protocol } = new URL(target);
        if (protocol === "http:" || protocol === "https:" || protocol === "mailto:") shell.openExternal(target);
      } catch {}
    };
    win.webContents.setWindowOpenHandler(({ url: target }) => {
      if (!isInternal(target)) { openExternalSafe(target); return { action: "deny" }; }
      return { action: "allow" };
    });
    win.webContents.on("will-navigate", (e, target) => {
      if (!isInternal(target)) { e.preventDefault(); openExternalSafe(target); }
    });
    win.webContents.on("before-input-event", (e, input) => {
      if (input.type === "keyDown" && (input.control || input.meta) && !input.alt && !input.shift && input.key.toLowerCase() === "r") {
        e.preventDefault();
        win.webContents.reload();
      }
    });
    // Closing the window hides it in normal mode; in dev mode it exits.
    win.on("close", (e) => {
      if (!devURL && !quitting) {
        e.preventDefault();
        if (hasWin()) win.hide();
      }
    });
    win.on("closed", () => { win = undefined; windowState = undefined; });
    await win.loadURL(url);
    if (!devURL) followUpdates(url);
  })().finally(() => { opening = undefined; });
  return opening;
}

// Thread browser: each visible tab of a thread's browser is a native view
// over the window, in a session of its own shared by every thread. The page
// gets no preload and no Node; the interface drives it through its debugger,
// which the core of the thread's node reaches over the panel channel.
const views = new Map();
const fromUI = (e) => hasWin() && e.sender === win.webContents;
// Only report idle duration. Input in other applications stays private.
let locked = false;
ipcMain.handle("window:idle", (e) => {
  if (!fromUI(e) || locked) return -1;
  const state = powerMonitor.getSystemIdleState(300);
  if (state === "locked" || state === "idle") return -1;
  return state === "unknown" ? null : powerMonitor.getSystemIdleTime() * 1000;
});
const systemNotices = new Map();
ipcMain.handle("window:notice", (e, id, title, body) => {
  if (!fromUI(e) || typeof id !== "string") return false;
  systemNotices.get(id)?.close();
  if (!title || !Notification.isSupported()) return false;
  const notice = new Notification({ title, body, icon: iconPath });
  systemNotices.set(id, notice);
  notice.on("click", () => {
    show();
    if (hasWin()) win.webContents.send("window:notice-open", id);
  });
  const remove = () => { if (systemNotices.get(id) === notice) systemNotices.delete(id); };
  notice.on("close", remove);
  return new Promise((resolve) => {
    notice.once("show", () => resolve(true));
    notice.once("failed", () => { remove(); resolve(false); });
    notice.show();
  });
});


ipcMain.on("window:hide", (e) => {
  if (fromUI(e)) win.hide();
});

// The browser session presents itself as plain Chrome: sign-in pages such as
// Google's refuse browsers whose user agent names Electron.
let browserSessionReady = false;
function browserSession() {
  if (browserSessionReady) return;
  browserSessionReady = true;
  const ses = session.fromPartition("persist:dory-browser");
  ses.setUserAgent(ses.getUserAgent().replace(/\s(Electron|dory-desktop|Dory)\/\S+/gi, ""));
}

function browserView(tab, target) {
  let v = views.get(tab);
  if (v) return v;
  browserSession();
  const view = new WebContentsView({ webPreferences: { partition: "persist:dory-browser", sandbox: true, contextIsolation: true, nodeIntegration: false } });
  v = { view, visible: false };
  views.set(tab, v);
  const wc = view.webContents;
  attachContextMenu(wc);
  // Popups (sign-in with Google and the like) open as real child windows, so
  // they keep window.opener and can hand the result back to the page. Other
  // new windows become tabs of the same thread; the page stays here. A parked
  // or zero-size view never opens a window.
  wc.setWindowOpenHandler(({ url: next, disposition, features }) => {
    if ((disposition === "new-window" || features) && v.visible) {
      return { action: "allow", overrideBrowserWindowOptions: { parent: hasWin() ? win : undefined, width: 520, height: 680, autoHideMenuBar: true } };
    }
    if (hasWin()) win.webContents.send("browser:open", tab, next);
    return { action: "deny" };
  });
  // Browser shortcuts typed in the page belong to the panel.
  wc.on("before-input-event", (e, input) => {
    if (input.type !== "keyDown" || input.alt || input.shift || !(process.platform === "darwin" ? input.meta : input.control)) return;
    const key = String(input.key).toLowerCase();
    if (!["t", "w", "l"].includes(key)) return;
    e.preventDefault();
    if (hasWin()) win.webContents.send("browser:key", tab, key);
  });
  wc.debugger.attach("1.3");
  wc.debugger.on("message", (_e, method, params) => { if (hasWin()) win.webContents.send("browser:event", tab, method, params); });
  wc.debugger.on("detach", () => { if (hasWin()) win.webContents.send("browser:gone", tab); });
  // A new tab is an empty black page until the user goes somewhere; real
  // pages keep the white default under their own background.
  const paint = (url) => view.setBackgroundColor(!url || url === "about:blank" ? "#000000" : "#ffffff");
  paint(target);
  wc.on("did-start-navigation", (_e, url, _inPage, isMain) => { if (isMain) paint(url); });
  win.contentView.addChildView(view);
  if (target) wc.loadURL(target).catch(() => {});
  return v;
}

function dropView(tab) {
  const v = views.get(tab);
  if (!v) return;
  views.delete(tab);
  try { v.view.webContents.debugger.detach(); } catch {}
  if (hasWin()) win.contentView.removeChildView(v.view);
  v.view.webContents.close();
}

const rect = (b) => ({ x: Math.round(b.x), y: Math.round(b.y), width: Math.max(0, Math.round(b.width)), height: Math.max(0, Math.round(b.height)) });

ipcMain.handle("window:capture", async (e) => {
  if (!fromUI(e) || e.senderFrame !== win.webContents.mainFrame || !win.isVisible() || win.isMinimized()) return "";
  const image = await win.capturePage();
  return image.isEmpty() ? "" : image.toPNG().toString("base64");
});

ipcMain.handle("browser:show", (e, tab, target, bounds) => {
  if (!fromUI(e)) return;
  const v = browserView(tab, target);
  const box = rect(bounds);
  v.view.setBounds(box);
  v.visible = box.width > 0 && box.height > 0;
  v.view.setVisible(v.visible);
});
ipcMain.handle("browser:bounds", (e, tab, bounds, visible) => {
  const v = fromUI(e) && views.get(tab);
  if (!v) return;
  const box = rect(bounds);
  v.view.setBounds(box);
  v.visible = visible !== false && box.width > 0 && box.height > 0;
  v.view.setVisible(v.visible);
});
ipcMain.handle("browser:hide", (e, tab) => { if (fromUI(e)) dropView(tab); });
// park hides a view and keeps its page, so coming back to the tab keeps it as it was.
ipcMain.handle("browser:park", (e, tab) => { const v = fromUI(e) && views.get(tab); if (v) { v.visible = false; v.view.setVisible(false); } });
// focusUI gives the keyboard back to the interface from a page view.
ipcMain.handle("browser:focus-ui", (e) => { if (fromUI(e)) win.webContents.focus(); });
// Cookie import: the settings (source browser and auto-import at start) live
// in this app's profile, as they belong to this machine's browsers.
const importFile = () => path.join(app.getPath("userData"), "browser-import.json");
function importSettings() {
  try { return { source: "", auto: false, ...JSON.parse(fs.readFileSync(importFile(), "utf8")) }; } catch { return { source: "", auto: false }; }
}
async function runImport(source) {
  browserSession();
  const cookies = require("./cookie-import");
  const id = source || importSettings().source || (await cookies.listSources()).default;
  return cookies.importCookies(session.fromPartition("persist:dory-browser"), id);
}
ipcMain.handle("browser:import-sources", async (e) => {
  if (!fromUI(e)) return;
  return { ...(await require("./cookie-import").listSources()), settings: importSettings() };
});
ipcMain.handle("browser:import-settings", (e, s) => {
  if (!fromUI(e)) return;
  const next = { source: String(s?.source || ""), auto: !!s?.auto };
  fs.writeFileSync(importFile(), JSON.stringify(next));
  return next;
});
ipcMain.handle("browser:import-cookies", (e, source) => { if (fromUI(e)) return runImport(source ? String(source) : ""); });
ipcMain.handle("browser:cdp", (e, tab, method, params) => {
  const v = fromUI(e) && views.get(tab);
  if (!v) throw new Error("no view");
  return v.view.webContents.debugger.sendCommand(method, params || {});
});

// Tunnel: a page of a remote node's thread asks for its localhost. The app
// listens on the same loopback port here and carries each connection, raw,
// through the interface to that node, so the page keeps its origin.
const tunnels = new Map();
const sockets = new Map();
let nextSocket = 0;
ipcMain.handle("tunnel:listen", (e, port) => new Promise((resolve) => {
  if (!fromUI(e)) return resolve(false);
  if (tunnels.has(port)) return resolve(true);
  const server = net.createServer((sock) => {
    const id = ++nextSocket;
    sockets.set(id, sock);
    if (hasWin()) win.webContents.send("tunnel:open", id, port);
    sock.on("data", (chunk) => { if (hasWin()) win.webContents.send("tunnel:data", id, chunk); });
    sock.on("close", () => { sockets.delete(id); if (hasWin()) win.webContents.send("tunnel:close", id); });
    sock.on("error", () => {});
  });
  server.once("error", () => resolve(false));
  server.listen(port, "127.0.0.1", () => { tunnels.set(port, server); resolve(true); });
}));
ipcMain.on("tunnel:write", (e, id, data) => { if (fromUI(e)) sockets.get(id)?.write(Buffer.from(data)); });
ipcMain.on("tunnel:end", (e, id) => { if (fromUI(e)) sockets.get(id)?.destroy(); });

// Started at sign-in, the app runs in the background without a window.
let hidden = process.argv.includes("--hidden");
let quitting = false;
let tray;

function show() {
  if (!hasWin()) {
    if (!quitting) open({ show: true }).catch((err) => console.error("dory: reopen:", err.message));
    return;
  }
  if (win.isMinimized()) win.restore();
  win.show();
  windowState?.applyPending();
  win.focus();
}

function quit() {
  quitting = true;
  app.quit();
}

function createTray() {
  // Trays draw small icons: 16 px on Windows and macOS, 22 px on Linux.
  const size = process.platform === "linux" ? 22 : 16;
  const icon = nativeImage.createFromPath(iconPath);
  tray = new Tray(icon.resize({ width: size, height: size, quality: "best" }));
  tray.setToolTip("Dory");
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: "Abrir Dory", click: show },
    { type: "separator" },
    { label: "Salir", click: quit },
  ]));
  tray.on("click", show);
}

// An AppImage is not integrated in the system by itself: the app installs
// its icon and its launcher entry, pointing at the AppImage, so it shows up
// in the application launcher with its icon.
function integrateAppImage() {
  if (process.platform !== "linux" || !process.env.APPIMAGE) return;
  const share = path.join(os.homedir(), ".local", "share");
  const icon = path.join(share, "icons", "hicolor", "512x512", "apps", "dory.png");
  const entry = path.join(share, "applications", "dory.desktop");
  try {
    fs.mkdirSync(path.dirname(icon), { recursive: true });
    fs.copyFileSync(path.join(__dirname, "build", "icon.png"), icon);
    fs.mkdirSync(path.dirname(entry), { recursive: true });
    fs.writeFileSync(entry, `[Desktop Entry]\nType=Application\nName=Dory\nComment=Tu entorno de trabajo con agentes\nExec="${process.env.APPIMAGE}" %U\nIcon=dory\nTerminal=false\nCategories=Development;\nStartupWMClass=Dory\n`);
  } catch {}
}

// macOS keeps its own menu: without one it loses the native shortcuts.
function applicationMenu() {
  if (process.platform !== "darwin") return null;
  return Menu.buildFromTemplate([
    {
      label: "Dory",
      submenu: [
        { label: "Acerca de Dory", role: "about" },
        { type: "separator" },
        { label: "Ocultar Dory", role: "hide" },
        { label: "Ocultar los demás", role: "hideOthers" },
        { label: "Mostrar todo", role: "unhide" },
        { type: "separator" },
        { label: "Salir de Dory", role: "quit" },
      ],
    },
    {
      label: "Edición",
      submenu: [
        { label: "Deshacer", role: "undo" },
        { label: "Rehacer", role: "redo" },
        { type: "separator" },
        { label: "Cortar", role: "cut" },
        { label: "Copiar", role: "copy" },
        { label: "Pegar", role: "paste" },
        { label: "Seleccionar todo", role: "selectAll" },
      ],
    },
    {
      label: "Ventana",
      submenu: [
        { label: "Minimizar", role: "minimize" },
        { label: "Cerrar", role: "close" },
        { type: "separator" },
        { label: "Traer todo al frente", role: "front" },
      ],
    },
  ]);
}

// The app opens with the session, in the background. macOS marks the launch
// as opened at login; Linux has no login items in Electron, so it gets an
// autostart entry.
function startAtLogin() {
  if (!app.isPackaged) return;
  if (process.platform === "darwin") {
    app.setLoginItemSettings({ openAtLogin: true });
    return;
  }
  if (process.platform === "win32") {
    app.setLoginItemSettings({ openAtLogin: true, args: ["--hidden"] });
    return;
  }
  const exec = process.env.APPIMAGE || process.execPath;
  const entry = path.join(os.homedir(), ".config", "autostart", "dory.desktop");
  try {
    fs.mkdirSync(path.dirname(entry), { recursive: true });
    fs.writeFileSync(entry, `[Desktop Entry]\nType=Application\nName=Dory\nExec="${exec}" --hidden\nIcon=dory\nX-GNOME-Autostart-enabled=true\n`);
  } catch {}
}

// Chromium decodes video on the CPU on Linux unless VA-API is switched on. The
// device panel decodes a high-resolution H.264 stream, so let the GPU do it.
if (process.platform === "linux") app.commandLine.appendSwitch("enable-features", "AcceleratedVideoDecodeLinuxGL,AcceleratedVideoDecodeLinuxZeroCopyGL,VaapiIgnoreDriverChecks");

// One window per machine: a second launch focuses the first.
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", show);
  // Windows holds the quit until the core has shut down (see stopCoreAndWait).
  let coreStopping;
  app.on("before-quit", (e) => {
    windowState?.flush();
    quitting = true;
    if (process.platform !== "win32" || !core) return stopCore();
    e.preventDefault();
    coreStopping ??= stopCoreAndWait().then(() => { core = undefined; app.quit(); });
  });
  app.whenReady().then(() => {
    if (devURL && process.platform === "darwin" && app.dock) app.dock.setIcon(iconPath);
    powerMonitor.on("lock-screen", () => { locked = true; });
    powerMonitor.on("unlock-screen", () => { locked = false; });
    Menu.setApplicationMenu(applicationMenu());
    if (process.platform === "darwin" && !devURL && app.isPackaged) {
      if (app.getLoginItemSettings().wasOpenedAtLogin) hidden = true;
    }
    if (!devURL) {
      createTray();
      startAtLogin();
      integrateAppImage();
    }
    // Auto-import refreshes the browser's sign-ins from the chosen browser.
    if (importSettings().auto) runImport("").catch(() => {});
    open().catch((err) => {
      dialog.showErrorBox("Dory", `No se pudo arrancar el núcleo.\n\n${err.message}`);
      app.quit();
    });
  });
  app.on("activate", show);
  // The window only hides in normal mode; in dev mode closing it quits.
  app.on("window-all-closed", () => {
    if (devURL) app.quit();
  });
}
