const fs = require("node:fs");
const path = require("node:path");

const DEFAULTS = {
  width: 1400,
  height: 900,
  minWidth: 380,
  minHeight: 500,
};

function isFiniteNumber(value) {
  return typeof value === "number" && Number.isFinite(value);
}

function isBoundsVisible(bounds, displays) {
  if (!Array.isArray(displays) || displays.length === 0) return true;
  if (!isFiniteNumber(bounds.x) || !isFiniteNumber(bounds.y)) return false;
  return displays.some((display) => {
    const area = display && display.workArea;
    if (!area) return false;
    const overlapX = Math.min(bounds.x + bounds.width, area.x + area.width) - Math.max(bounds.x, area.x);
    const overlapY = Math.min(bounds.y + bounds.height, area.y + area.height) - Math.max(bounds.y, area.y);
    const titleBarVisible = bounds.y >= area.y - 20 && bounds.y <= area.y + area.height - 50;
    return overlapX >= 100 && overlapY >= 50 && titleBarVisible;
  });
}

function clampSize(width, height, displays) {
  let w = Math.max(DEFAULTS.minWidth, Math.round(isFiniteNumber(width) && width > 0 ? width : DEFAULTS.width));
  let h = Math.max(DEFAULTS.minHeight, Math.round(isFiniteNumber(height) && height > 0 ? height : DEFAULTS.height));
  const primary = Array.isArray(displays) && displays[0] && displays[0].workArea;
  if (primary) {
    w = Math.min(w, Math.max(DEFAULTS.minWidth, primary.width));
    h = Math.min(h, Math.max(DEFAULTS.minHeight, primary.height));
  }
  return { width: w, height: h };
}

function loadWindowState(file, displays = []) {
  const fallback = {
    bounds: clampSize(DEFAULTS.width, DEFAULTS.height, displays),
    maximized: false,
    fullScreen: false,
  };
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return fallback;
  }
  if (!raw || typeof raw !== "object") return fallback;

  const src = raw.bounds && typeof raw.bounds === "object" ? raw.bounds : raw;
  const { width, height } = clampSize(src.width, src.height, displays);
  const candidate = {
    x: isFiniteNumber(src.x) ? Math.round(src.x) : undefined,
    y: isFiniteNumber(src.y) ? Math.round(src.y) : undefined,
    width,
    height,
  };

  const bounds = isBoundsVisible(candidate, displays)
    ? { x: candidate.x, y: candidate.y, width: candidate.width, height: candidate.height }
    : { width: candidate.width, height: candidate.height };

  return {
    bounds,
    maximized: Boolean(raw.maximized),
    fullScreen: Boolean(raw.fullScreen),
  };
}

function saveWindowState(file, state) {
  if (!file || !state) return;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const data = JSON.stringify(state);
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, data);
    fs.renameSync(tmp, file);
  } catch {
    try { fs.writeFileSync(file, JSON.stringify(state)); } catch {}
  }
}

function trackWindowState(win, file, { show = true, initialState, delay = 250 } = {}) {
  const pending = {
    maximized: !show && Boolean(initialState?.maximized),
    fullScreen: !show && Boolean(initialState?.fullScreen),
  };
  let lastBounds = initialState?.bounds ? { ...initialState.bounds } : { width: DEFAULTS.width, height: DEFAULTS.height };
  let timer;

  function applyState(state) {
    if (!win || win.isDestroyed()) return;
    if (state.fullScreen) {
      win.setFullScreen(true);
    } else if (state.maximized) {
      win.maximize();
    }
  }

  function applyPending() {
    if (!pending.maximized && !pending.fullScreen) return;
    const next = { maximized: pending.maximized, fullScreen: pending.fullScreen };
    pending.maximized = false;
    pending.fullScreen = false;
    applyState(next);
  }

  function flush() {
    if (timer) {
      clearTimeout(timer);
      timer = undefined;
    }
    if (!win || win.isDestroyed()) return;
    if (pending.maximized || pending.fullScreen) return;
    if (!win.isMinimized()) {
      const normal = typeof win.getNormalBounds === "function" ? win.getNormalBounds() : win.getBounds();
      if (normal && isFiniteNumber(normal.width) && isFiniteNumber(normal.height)) {
        lastBounds = {
          x: Math.round(normal.x),
          y: Math.round(normal.y),
          width: Math.round(normal.width),
          height: Math.round(normal.height),
        };
      }
    }
    saveWindowState(file, {
      bounds: lastBounds,
      maximized: win.isMaximized(),
      fullScreen: win.isFullScreen(),
    });
  }

  function schedule() {
    if (pending.maximized || pending.fullScreen) return;
    clearTimeout(timer);
    timer = setTimeout(flush, delay);
  }

  win.on("resize", schedule);
  win.on("move", schedule);
  win.on("maximize", flush);
  win.on("unmaximize", flush);
  win.on("enter-full-screen", flush);
  win.on("leave-full-screen", flush);
  win.on("close", flush);
  win.on("closed", () => {
    clearTimeout(timer);
    timer = undefined;
  });

  if (show && initialState) {
    applyState(initialState);
  }

  return { flush, applyPending };
}

module.exports = {
  DEFAULTS,
  isBoundsVisible,
  loadWindowState,
  saveWindowState,
  trackWindowState,
};
