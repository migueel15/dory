const test = require("node:test");
const assert = require("node:assert/strict");
const EventEmitter = require("node:events");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { DEFAULTS, loadWindowState, saveWindowState, trackWindowState } = require("./window-state");

function tmpFile() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dory-win-state-"));
  return {
    file: path.join(dir, "window-state.json"),
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}

function fakeWindow(initial = {}) {
  const emitter = new EventEmitter();
  let bounds = { x: 100, y: 100, width: 1200, height: 800, ...initial.bounds };
  let maximized = Boolean(initial.maximized);
  let fullScreen = Boolean(initial.fullScreen);
  let minimized = Boolean(initial.minimized);
  let destroyed = false;
  const calls = [];

  return Object.assign(emitter, {
    calls,
    isDestroyed: () => destroyed,
    isMaximized: () => maximized,
    isFullScreen: () => fullScreen,
    isMinimized: () => minimized,
    getNormalBounds: () => ({ ...bounds }),
    getBounds: () => ({ ...bounds }),
    maximize: () => {
      calls.push("maximize");
      maximized = true;
      emitter.emit("maximize");
    },
    setFullScreen: (flag) => {
      calls.push(`fullScreen:${flag}`);
      fullScreen = Boolean(flag);
      emitter.emit(fullScreen ? "enter-full-screen" : "leave-full-screen");
    },
    setTestBounds: (next) => { bounds = { ...next }; },
    setTestMinimized: (flag) => { minimized = Boolean(flag); },
    destroyTest: () => {
      destroyed = true;
      emitter.emit("closed");
    },
  });
}

test("loadWindowState returns defaults when file is missing or corrupt", () => {
  const { file, cleanup } = tmpFile();
  try {
    const displays = [{ workArea: { x: 0, y: 0, width: 1920, height: 1040 } }];
    assert.deepEqual(loadWindowState(file, displays), {
      bounds: { width: DEFAULTS.width, height: DEFAULTS.height },
      maximized: false,
      fullScreen: false,
    });

    fs.writeFileSync(file, "{not-json");
    assert.deepEqual(loadWindowState(file, displays), {
      bounds: { width: DEFAULTS.width, height: DEFAULTS.height },
      maximized: false,
      fullScreen: false,
    });
  } finally {
    cleanup();
  }
});

test("loadWindowState restores valid bounds, maximized and fullScreen", () => {
  const { file, cleanup } = tmpFile();
  try {
    const displays = [{ workArea: { x: 0, y: 0, width: 1920, height: 1040 } }];
    saveWindowState(file, {
      bounds: { x: 120, y: 80, width: 1280, height: 760 },
      maximized: true,
      fullScreen: false,
    });

    assert.deepEqual(loadWindowState(file, displays), {
      bounds: { x: 120, y: 80, width: 1280, height: 760 },
      maximized: true,
      fullScreen: false,
    });
  } finally {
    cleanup();
  }
});

test("loadWindowState drops off-screen coordinates and clamps oversized dimensions", () => {
  const { file, cleanup } = tmpFile();
  try {
    const displays = [{ workArea: { x: 0, y: 0, width: 1366, height: 728 } }];
    saveWindowState(file, {
      bounds: { x: 2500, y: 100, width: 1800, height: 1000 },
      maximized: false,
      fullScreen: true,
    });

    assert.deepEqual(loadWindowState(file, displays), {
      bounds: { width: 1366, height: 728 },
      maximized: false,
      fullScreen: true,
    });
  } finally {
    cleanup();
  }
});

test("trackWindowState restores maximized/fullScreen immediately when shown and saves on events", () => {
  const { file, cleanup } = tmpFile();
  try {
    const win = fakeWindow({ bounds: { x: 50, y: 60, width: 1100, height: 700 } });
    const tracker = trackWindowState(win, file, {
      show: true,
      initialState: { bounds: { x: 50, y: 60, width: 1100, height: 700 }, maximized: true, fullScreen: false },
      delay: 10,
    });

    assert.deepEqual(win.calls, ["maximize"]);
    assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), {
      bounds: { x: 50, y: 60, width: 1100, height: 700 },
      maximized: true,
      fullScreen: false,
    });

    win.setFullScreen(true);
    assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), {
      bounds: { x: 50, y: 60, width: 1100, height: 700 },
      maximized: true,
      fullScreen: true,
    });

    win.setTestMinimized(true);
    win.setTestBounds({ x: -32000, y: -32000, width: 160, height: 28 });
    tracker.flush();
    assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")).bounds, {
      x: 50, y: 60, width: 1100, height: 700,
    });

    win.destroyTest();
  } finally {
    cleanup();
  }
});

test("trackWindowState defers maximized/fullScreen when started hidden until applyPending", () => {
  const { file, cleanup } = tmpFile();
  try {
    const initialState = { bounds: { x: 80, y: 90, width: 1200, height: 800 }, maximized: false, fullScreen: true };
    saveWindowState(file, initialState);

    const win = fakeWindow({ bounds: initialState.bounds });
    const tracker = trackWindowState(win, file, {
      show: false,
      initialState,
      delay: 10,
    });

    assert.deepEqual(win.calls, []);
    // Flushing while hidden with pending state must not clobber the saved fullScreen flag.
    tracker.flush();
    assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).fullScreen, true);

    tracker.applyPending();
    assert.deepEqual(win.calls, ["fullScreen:true"]);
    assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).fullScreen, true);

    win.destroyTest();
  } finally {
    cleanup();
  }
});
