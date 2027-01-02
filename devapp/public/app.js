import {
  backspacePairCode,
  enterPairCodeDigit,
  groupThreadsByNode,
  pairCodeValue,
  buildWorktreeQuery,
  buildListItems,
  filterItems,
  hasStartingItem,
} from "./model.js";

const dev = window.doryDev;

const els = {
  mainView: document.getElementById("main-view"),
  pairView: document.getElementById("pair-view"),
  list: document.getElementById("list"),
  emptyMsg: document.getElementById("empty-msg"),
  errorMsg: document.getElementById("error-msg"),
  search: document.getElementById("search"),
  refreshBtn: document.getElementById("refresh-btn"),
  settingsBtn: document.getElementById("settings-btn"),
  updateBanner: document.getElementById("update-banner"),
  updateBtn: document.getElementById("update-btn"),
  progressBanner: document.getElementById("progress-banner"),
  progressText: document.getElementById("progress-text"),
  progressPct: document.getElementById("progress-pct"),
  progressBar: document.getElementById("progress-bar"),
  pullIndicator: document.getElementById("pull-indicator"),
  pairForm: document.getElementById("pair-form"),
  pairAddress: document.getElementById("pair-address"),
  pairCode: document.getElementById("pair-code"),
  pairError: document.getElementById("pair-error"),
  settingsDialog: document.getElementById("settings-dialog"),
  nodesList: document.getElementById("nodes-list"),
  settingsPairForm: document.getElementById("settings-pair-form"),
  settingsAddress: document.getElementById("settings-address"),
  settingsCode: document.getElementById("settings-code"),
  settingsPairError: document.getElementById("settings-pair-error"),
  resetTrialSection: document.getElementById("reset-trial-section"),
  resetTrialBtn: document.getElementById("reset-trial-btn"),
  menuDialog: document.getElementById("menu-dialog"),
  menuTitle: document.getElementById("menu-title"),
  menuSub: document.getElementById("menu-sub"),
  menuActions: document.getElementById("menu-actions"),
  seedDialog: document.getElementById("seed-dialog"),
  logsDialog: document.getElementById("logs-dialog"),
  logsTitle: document.getElementById("logs-title"),
  logsOutput: document.getElementById("logs-output"),
  memoryDialog: document.getElementById("memory-dialog"),
  memoryList: document.getElementById("memory-list"),
};

const state = {
  nodes: [],
  items: [],
  query: "",
  pollTimer: null,
  refreshing: false,
  selectedItem: null,
  logsName: "core",
  // Environment the user tapped, opened or installed as soon as it is ready.
  waiting: null,
  // Environment whose open or install is in flight, to show it on its button.
  busy: null,
  updateTarget: null,
};

function showError(msg) {
  els.errorMsg.textContent = msg || "";
  els.errorMsg.hidden = !msg;
}

function showProgress(message, percent) {
  if (!message) {
    els.progressBanner.hidden = true;
    return;
  }
  els.progressBanner.hidden = false;
  els.progressText.textContent = message;
  const pct = Number.isFinite(percent) ? Math.max(0, Math.min(100, Math.round(percent))) : null;
  els.progressPct.textContent = pct === null ? "" : `${pct}%`;
  els.progressBar.style.width = pct === null ? "35%" : `${pct}%`;
}

function clearProgressSoon(delay = 2500) {
  window.setTimeout(() => showProgress("", null), delay);
}

// Cards are kept between polls and rebuilt only when what they show changes, so
// a refresh never cuts a press or replays an animation.
const cards = new Map();
// Reused: a new node here would shift every card after it on each refresh, and
// a moved card replays its entry animation.
let sectionTitle = null;

function isAvailable(item) {
  return item.connected && Boolean(item.worktree) && !["outdated", "offline", "missing_service"].includes(item.state);
}

function canInstall(item) {
  return dev.platform !== "desktop" && Boolean(item.changes && item.changes.mobile);
}

function busyMode(item) {
  if (state.busy && state.busy.key === item.key) return state.busy.mode;
  if (state.waiting && state.waiting.key === item.key) return state.waiting.mode;
  return "";
}

function element(tag, className, text) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text) el.textContent = text;
  return el;
}

function actionButton(label, className, busy, disabled, onClick) {
  const btn = element("button", `btn ${className}`);
  btn.type = "button";
  btn.disabled = disabled;
  if (busy) btn.appendChild(element("span", "spinner"));
  btn.appendChild(document.createTextNode(label));
  btn.addEventListener("click", onClick);
  return btn;
}

function buildCard(item) {
  const available = isAvailable(item);
  const busy = busyMode(item);
  const card = element("li", available ? "card" : "card unavailable");

  const head = element("div", "card-head");
  const text = element("div", "card-text");
  text.appendChild(element("div", "card-title", item.title));
  const meta = element("div", "card-meta");
  const status = element("span", `status ${item.state}`);
  status.appendChild(element("span", item.state === "starting" ? "spinner" : "dot"));
  status.appendChild(document.createTextNode(item.stateLabel));
  meta.appendChild(status);
  meta.appendChild(element("span", "node", item.nodeName));
  text.appendChild(meta);
  head.appendChild(text);

  if (available) {
    const menuBtn = element("button", "icon-button card-menu");
    menuBtn.type = "button";
    menuBtn.title = "Más acciones";
    menuBtn.setAttribute("aria-label", `Acciones de ${item.title}`);
    menuBtn.innerHTML =
      '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="5" cy="12" r="1.3"/><circle cx="12" cy="12" r="1.3"/><circle cx="19" cy="12" r="1.3"/></svg>';
    menuBtn.addEventListener("click", () => openRowMenu(item));
    head.appendChild(menuBtn);
  }
  card.appendChild(head);

  if (item.state === "failed" && item.error) {
    card.appendChild(element("div", "card-error", item.error));
  }

  if (available) {
    const actions = element("div", "card-actions");
    const disabled = Boolean(busy);
    actions.appendChild(
      actionButton(busy === "open" ? "Abriendo…" : "Abrir", "primary", busy === "open", disabled, () =>
        startAndRun(item, "open"),
      ),
    );
    if (canInstall(item)) {
      actions.appendChild(
        actionButton(busy === "install" ? "Instalando…" : "Instalar app", "secondary", busy === "install", disabled, () =>
          startAndRun(item, "install"),
        ),
      );
    }
    card.appendChild(actions);
  }
  return card;
}

function renderList() {
  const visible = filterItems(state.items, state.query);
  // Features that can be opened go first; the rest only inform.
  const ordered = [...visible.filter(isAvailable), ...visible.filter((it) => !isAvailable(it))];
  const nodes = [];
  const seen = new Set();

  for (const item of ordered) {
    const sig = JSON.stringify([
      item.title,
      item.nodeName,
      item.state,
      item.error,
      item.worktree && item.worktree.id,
      item.primaryThread.id,
      canInstall(item),
      busyMode(item),
    ]);
    let entry = cards.get(item.key);
    if (!entry || entry.sig !== sig) {
      const el = buildCard(item);
      if (!entry) {
        el.classList.add("enter");
        // Only new cards animate; reordering one later must not replay it.
        el.addEventListener("animationend", () => el.classList.remove("enter"), { once: true });
      }
      entry = { sig, el };
      cards.set(item.key, entry);
    }
    seen.add(item.key);
    nodes.push(entry.el);
  }

  const firstUnavailable = ordered.findIndex((it) => !isAvailable(it));
  if (firstUnavailable >= 0) {
    sectionTitle = sectionTitle || element("li", "list-section", "No disponibles");
    nodes.splice(firstUnavailable, 0, sectionTitle);
  }

  for (const key of cards.keys()) {
    if (!seen.has(key) && !state.items.some((it) => it.key === key)) cards.delete(key);
  }

  for (const child of [...els.list.children]) {
    if (!nodes.includes(child)) child.remove();
  }
  nodes.forEach((node, index) => {
    if (els.list.children[index] !== node) els.list.insertBefore(node, els.list.children[index] || null);
  });

  els.emptyMsg.textContent = state.query
    ? "Ninguna funcionalidad coincide con la búsqueda."
    : "No hay funcionalidades en desarrollo.";
  els.emptyMsg.hidden = visible.length > 0;
}

function renderNodesList() {
  els.nodesList.innerHTML = "";
  if (state.nodes.length === 0) {
    const li = document.createElement("li");
    li.className = "hint";
    li.textContent = "No hay nodos emparejados.";
    els.nodesList.appendChild(li);
    return;
  }

  for (const node of state.nodes) {
    const li = document.createElement("li");
    const info = document.createElement("div");
    const name = document.createElement("div");
    name.className = "node-name";
    name.textContent = node.name || node.address;
    const addr = document.createElement("div");
    addr.className = "node-addr";
    addr.textContent = node.address;
    info.appendChild(name);
    info.appendChild(addr);

    const forgetBtn = document.createElement("button");
    forgetBtn.type = "button";
    forgetBtn.className = "forget-btn";
    forgetBtn.textContent = "Olvidar";
    forgetBtn.addEventListener("click", async () => {
      try {
        await dev.forget({ id: node.id });
        await refresh();
        renderNodesList();
      } catch (err) {
        showError(err.message);
      }
    });

    li.appendChild(info);
    li.appendChild(forgetBtn);
    els.nodesList.appendChild(li);
  }
}

function scheduleNextPoll() {
  if (state.pollTimer) {
    window.clearTimeout(state.pollTimer);
    state.pollTimer = null;
  }
  if (document.visibilityState !== "visible") return;
  if (state.nodes.length === 0) return;

  const delay = hasStartingItem(state.items) ? 2000 : 5000;
  state.pollTimer = window.setTimeout(() => {
    refresh({ silent: true });
  }, delay);
}

async function checkDevAppUpdate(localNodeId, localThreadId) {
  if (dev.platform !== "android" || !localNodeId || !localThreadId) return;
  try {
    const [inst, res] = await Promise.all([
      dev.installed(),
      dev.hub({
        nodeId: localNodeId,
        threadId: localThreadId,
        method: "POST",
        path: "/v1/dev-app",
      }),
    ]);
    if (res && res.status === 200 && res.body && res.body.state === "ready" && res.body.fingerprint) {
      if (!inst || inst.dev !== res.body.fingerprint) {
        state.updateTarget = { nodeId: localNodeId, threadId: localThreadId };
        els.updateBanner.hidden = false;
        return;
      }
    }
    els.updateBanner.hidden = true;
  } catch {
    // Endpoint may not exist yet (404) or hub unavailable; ignore silently.
  }
}

async function refresh({ silent = false } = {}) {
  if (state.refreshing) return;
  state.refreshing = true;
  if (!silent) {
    showError("");
    els.pullIndicator.classList.add("refreshing");
    els.pullIndicator.hidden = false;
  }

  try {
    const nodes = await dev.nodes();
    state.nodes = nodes;

    if (nodes.length === 0) {
      els.mainView.hidden = true;
      els.pairView.hidden = false;
      els.updateBanner.hidden = true;
      return;
    }

    els.pairView.hidden = true;
    els.mainView.hidden = false;

    const [mesh, threads] = await Promise.all([
      dev.api({ path: "/api/mesh" }),
      dev.api({ path: "/api/threads" }),
    ]);

    const threadList = Array.isArray(threads) ? threads : (threads && threads.threads) || [];
    const groups = groupThreadsByNode(threadList, mesh, nodes);
    const worktreesByNode = {};
    const nodeErrors = {};

    await Promise.all(
      groups
        .filter((g) => g.connected && g.threads.length > 0)
        .map(async (group) => {
          const qs = buildWorktreeQuery(group.threads);
          try {
            const res = await dev.hub({
              nodeId: group.nodeId,
              threadId: group.threads[0].id,
              method: "GET",
              path: `/v1/worktrees${qs}`,
            });
            if (res && res.status >= 200 && res.status < 300 && res.body) {
              worktreesByNode[group.nodeId] = Array.isArray(res.body.worktrees)
                ? res.body.worktrees
                : [];
            } else {
              const code = res && res.body && res.body.error && res.body.error.code;
              nodeErrors[group.nodeId] = code || "hub_error";
            }
          } catch {
            nodeErrors[group.nodeId] = "tools_missing";
          }
        })
    );

    state.items = buildListItems({
      threads: threadList,
      mesh,
      fallbackNodes: nodes,
      worktreesByNode,
      nodeErrors,
    });

    renderList();
    resumeWaiting();

    const localGroup = groups.find((g) => g.connected && g.threads.length > 0);
    if (localGroup && !silent) {
      checkDevAppUpdate(localGroup.nodeId, localGroup.threads[0].id);
    }
  } catch (err) {
    showError(err && err.message ? err.message : "No se pudo actualizar la lista");
  } finally {
    state.refreshing = false;
    els.pullIndicator.classList.remove("refreshing");
    els.pullIndicator.hidden = true;
    scheduleNextPoll();
  }
}

async function runWhenReady(item, mode) {
  const request = {
    nodeId: item.nodeId,
    threadId: item.primaryThread.id,
    worktree: item.worktree.id,
    title: item.title,
  };
  state.busy = { key: item.key, mode };
  renderList();
  try {
    showProgress(mode === "install" ? "Instalando Dory Prueba…" : "Abriendo entorno…", null);
    await dev[mode](request);
    clearProgressSoon(1200);
  } catch (err) {
    showProgress("", null);
    showError(err.message);
  } finally {
    state.busy = null;
    renderList();
  }
}

async function startAndRun(item, mode) {
  if (!item.connected) {
    showError("Este nodo no está conectado.");
    return;
  }
  if (item.state === "missing_service" || !item.worktree) {
    showError("Falta el servicio dory-dev en este nodo.");
    return;
  }
  showError("");
  state.waiting = null;
  if (item.state === "ready") {
    await runWhenReady(item, mode);
    return;
  }

  try {
    state.busy = { key: item.key, mode };
    renderList();
    showProgress("Arrancando entorno…", null);
    const res = await dev.hub({
      nodeId: item.nodeId,
      threadId: item.primaryThread.id,
      method: "POST",
      path: `/v1/worktrees/${encodeURIComponent(item.worktree.id)}/open`,
    });

    if (res && res.status === 202) {
      state.waiting = { key: item.key, mode };
      state.busy = null;
      renderList();
      await refresh({ silent: true });
      return;
    }

    state.busy = null;
    renderList();
    showProgress("", null);
    const errBody = res && res.body && res.body.error;
    if (errBody && errBody.code === "low_memory") {
      openLowMemoryDialog(item, mode, errBody.running || []);
      return;
    }
    showError((errBody && errBody.message) || "No se pudo arrancar el entorno.");
  } catch (err) {
    state.busy = null;
    renderList();
    showProgress("", null);
    showError(err.message);
  }
}

async function resumeWaiting() {
  if (!state.waiting) return;
  const { key, mode } = state.waiting;
  const item = state.items.find((it) => it.key === key);
  if (!item || item.state === "starting") return;
  state.waiting = null;
  if (item.state === "ready") {
    await runWhenReady(item, mode);
    return;
  }
  renderList();
  showProgress("", null);
  showError(item.error || "El entorno no llegó a arrancar.");
}

function openLowMemoryDialog(targetItem, mode, running) {
  els.memoryList.innerHTML = "";

  if (!Array.isArray(running) || running.length === 0) {
    const p = document.createElement("p");
    p.className = "hint";
    p.textContent = "No hay entornos en marcha para parar.";
    els.memoryList.appendChild(p);
  } else {
    for (const wt of running) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "menu-btn";
      btn.textContent = `Parar ${wt.branch || wt.name || wt.id}`;
      btn.addEventListener("click", async () => {
        try {
          await dev.hub({
            nodeId: targetItem.nodeId,
            threadId: targetItem.primaryThread.id,
            method: "POST",
            path: `/v1/worktrees/${encodeURIComponent(wt.id)}/stop`,
          });
          els.memoryDialog.close();
          await startAndRun(targetItem, mode);
        } catch (err) {
          showError(err.message);
        }
      });
      els.memoryList.appendChild(btn);
    }
  }

  els.memoryDialog.showModal();
}

function openRowMenu(item) {
  state.selectedItem = item;
  els.menuTitle.textContent = item.title;
  els.menuSub.textContent = [item.branch, item.threads.length > 1 ? `${item.threads.length} hilos` : ""].filter(Boolean).join(" · ");
  els.menuActions.innerHTML = "";

  const addAction = (label, handler, cls = "") => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `menu-btn ${cls}`.trim();
    btn.textContent = label;
    btn.addEventListener("click", async () => {
      els.menuDialog.close();
      await handler();
    });
    els.menuActions.appendChild(btn);
  };

  if (item.worktree && item.connected) {
    addAction("Parar", () => hubWorktreeAction(item, "stop"));
    addAction("Reiniciar", () => hubWorktreeAction(item, "restart"));
    addAction("Cambiar datos…", () => {
      els.seedDialog.showModal();
    });
    addAction("Ver registro", () => openLogsDialog(item));
  } else {
    const p = document.createElement("p");
    p.className = "hint";
    p.textContent = "Sin acciones disponibles para este estado.";
    els.menuActions.appendChild(p);
  }

  els.menuDialog.showModal();
}

async function hubWorktreeAction(item, action, body) {
  try {
    const res = await dev.hub({
      nodeId: item.nodeId,
      threadId: item.primaryThread.id,
      method: "POST",
      path: `/v1/worktrees/${encodeURIComponent(item.worktree.id)}/${action}`,
      body,
    });
    if (res && res.status >= 400) {
      const msg = res.body && res.body.error && res.body.error.message;
      showError(msg || "La acción ha fallado.");
    }
    await refresh({ silent: true });
  } catch (err) {
    showError(err.message);
  }
}

async function loadLogs(item, name) {
  els.logsOutput.textContent = "Cargando…";
  try {
    const res = await dev.hub({
      nodeId: item.nodeId,
      threadId: item.primaryThread.id,
      method: "GET",
      path: `/v1/worktrees/${encodeURIComponent(item.worktree.id)}/logs?name=${encodeURIComponent(name)}`,
    });
    if (res && res.status >= 200 && res.status < 300) {
      els.logsOutput.textContent = typeof res.body === "string" ? res.body : JSON.stringify(res.body, null, 2);
    } else {
      els.logsOutput.textContent = "No se pudo cargar el registro.";
    }
  } catch (err) {
    els.logsOutput.textContent = err.message;
  }
}

function openLogsDialog(item) {
  state.selectedItem = item;
  state.logsName = "core";
  els.logsTitle.textContent = `Registro · ${item.branch || item.title}`;
  for (const btn of els.logsDialog.querySelectorAll("[data-log-name]")) {
    btn.classList.toggle("active", btn.dataset.logName === "core");
  }
  els.logsDialog.showModal();
  loadLogs(item, "core");
}

function createPairCodeInput(container, label) {
  container.replaceChildren();
  const boxes = [];
  let slots = ["", "", "", "", "", "", "", ""];
  let composing = -1;

  const focusBox = (index) => {
    const box = boxes[index];
    if (!box) return;
    box.focus({ preventScroll: true });
    box.select();
  };

  const paint = (next, focus) => {
    slots = next;
    boxes.forEach((box, index) => {
      if (box.value !== slots[index]) box.value = slots[index];
    });
    if (focus !== undefined) focusBox(focus);
  };

  for (let index = 0; index < 8; index++) {
    if (index === 4) {
      const sep = document.createElement("span");
      sep.className = "pair-code-sep";
      sep.setAttribute("aria-hidden", "true");
      sep.textContent = "-";
      container.append(sep);
    }
    const box = document.createElement("input");
    box.type = "text";
    box.setAttribute("size", "1");
    box.inputMode = "numeric";
    box.setAttribute("inputmode", "numeric");
    box.autocomplete = "off";
    box.setAttribute("autocomplete", "off");
    box.spellcheck = false;
    box.setAttribute("aria-label", `${label} ${index + 1} de 8`);
    box.addEventListener("focus", () => box.select());
    box.addEventListener("click", () => box.select());
    box.addEventListener("keydown", (event) => {
      if (event.key === "Backspace") {
        event.preventDefault();
        const next = backspacePairCode(slots, index);
        paint(next.slots, next.focus);
      } else if (event.key === "Delete") {
        event.preventDefault();
        const next = slots.slice();
        next[index] = "";
        paint(next, index);
      } else if (event.key === "ArrowLeft") {
        event.preventDefault();
        focusBox(Math.max(0, index - 1));
      } else if (event.key === "ArrowRight") {
        event.preventDefault();
        focusBox(Math.min(7, index + 1));
      } else if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !/^\d$/.test(event.key)) {
        event.preventDefault();
      }
    });
    box.addEventListener("paste", (event) => {
      event.preventDefault();
      const text = (event.clipboardData || window.clipboardData)?.getData("text") || "";
      const next = enterPairCodeDigit(slots, index, text);
      paint(next.slots, next.focus);
    });
    box.addEventListener("compositionstart", () => {
      composing = index;
    });
    box.addEventListener("compositionend", (event) => {
      if (composing !== index) return;
      composing = -1;
      const next = enterPairCodeDigit(slots, index, event.target.value);
      paint(next.slots, next.focus);
    });
    box.addEventListener("input", (event) => {
      if (composing === index || event.isComposing) return;
      const next = enterPairCodeDigit(slots, index, event.target.value);
      paint(next.slots, next.focus);
    });
    boxes.push(box);
    container.append(box);
  }

  return {
    value: () => pairCodeValue(slots),
    clear() {
      composing = -1;
      paint(["", "", "", "", "", "", "", ""]);
    },
    focus() {
      const firstEmpty = slots.findIndex((digit) => !digit);
      focusBox(firstEmpty === -1 ? 0 : firstEmpty);
    },
  };
}

async function handlePairSubmit(addressInput, codeInput, errorEl, onDone) {
  errorEl.hidden = true;
  try {
    await dev.pair({
      address: addressInput.value.trim(),
      code: codeInput.value(),
    });
    addressInput.value = "";
    codeInput.clear();
    if (onDone) onDone();
    await refresh();
  } catch (err) {
    errorEl.textContent = err.message;
    errorEl.hidden = false;
  }
}

function setupEvents() {
  els.search.addEventListener("input", () => {
    state.query = els.search.value;
    renderList();
  });

  els.refreshBtn.addEventListener("click", () => refresh());

  els.settingsBtn.addEventListener("click", () => {
    renderNodesList();
    els.resetTrialSection.hidden = dev.platform !== "android";
    els.settingsDialog.showModal();
  });

  els.updateBtn.addEventListener("click", async () => {
    if (!state.updateTarget) return;
    try {
      els.updateBtn.disabled = true;
      await dev.updateSelf(state.updateTarget);
    } catch (err) {
      showError(err.message);
    } finally {
      els.updateBtn.disabled = false;
    }
  });

  const pairCode = createPairCodeInput(els.pairCode, "Código de emparejamiento");
  const settingsCode = createPairCodeInput(els.settingsCode, "Código de emparejamiento");

  els.pairForm.addEventListener("submit", (ev) => {
    ev.preventDefault();
    handlePairSubmit(els.pairAddress, pairCode, els.pairError);
  });

  els.settingsPairForm.addEventListener("submit", (ev) => {
    ev.preventDefault();
    handlePairSubmit(els.settingsAddress, settingsCode, els.settingsPairError, renderNodesList);
  });

  els.resetTrialBtn.addEventListener("click", async () => {
    try {
      await dev.resetTrial();
    } catch (err) {
      showError(err.message);
    }
  });

  for (const closeBtn of document.querySelectorAll("[data-close]")) {
    closeBtn.addEventListener("click", () => {
      const dlg = document.getElementById(closeBtn.dataset.close);
      if (dlg) dlg.close();
    });
  }

  // Tapping outside a sheet closes it. The backdrop reports the dialog itself as
  // target, and so does its padding, hence the check against its box.
  for (const dlg of document.querySelectorAll("dialog")) {
    const outside = (ev) => {
      const box = dlg.getBoundingClientRect();
      return (
        ev.target === dlg &&
        (ev.clientX < box.left || ev.clientX > box.right || ev.clientY < box.top || ev.clientY > box.bottom)
      );
    };
    // A drag that starts inside, such as selecting log text, must not close it.
    let startedOutside = false;
    dlg.addEventListener("pointerdown", (ev) => {
      startedOutside = outside(ev);
    });
    dlg.addEventListener("click", (ev) => {
      if (startedOutside && outside(ev)) dlg.close();
    });
  }

  for (const seedBtn of els.seedDialog.querySelectorAll("[data-seed]")) {
    seedBtn.addEventListener("click", async () => {
      els.seedDialog.close();
      if (state.selectedItem) {
        await hubWorktreeAction(state.selectedItem, "seed", { mode: seedBtn.dataset.seed });
      }
    });
  }

  for (const logBtn of els.logsDialog.querySelectorAll("[data-log-name]")) {
    logBtn.addEventListener("click", () => {
      state.logsName = logBtn.dataset.logName;
      for (const b of els.logsDialog.querySelectorAll("[data-log-name]")) {
        b.classList.toggle("active", b === logBtn);
      }
      if (state.selectedItem) {
        loadLogs(state.selectedItem, state.logsName);
      }
    });
  }

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") {
      refresh({ silent: true });
    } else if (state.pollTimer) {
      window.clearTimeout(state.pollTimer);
      state.pollTimer = null;
    }
  });

  // Pull-to-refresh on touch devices.
  let touchStartY = 0;
  let pulling = false;
  document.addEventListener("touchstart", (ev) => {
    if (window.scrollY === 0 && ev.touches.length === 1) {
      touchStartY = ev.touches[0].clientY;
      pulling = true;
    }
  }, { passive: true });
  document.addEventListener("touchmove", (ev) => {
    if (!pulling) return;
    if (ev.touches[0].clientY - touchStartY > 70) {
      els.pullIndicator.hidden = false;
    }
  }, { passive: true });
  document.addEventListener("touchend", (ev) => {
    if (!pulling) return;
    pulling = false;
    if (ev.changedTouches[0].clientY - touchStartY > 70) {
      refresh();
    } else {
      els.pullIndicator.hidden = true;
    }
  }, { passive: true });

  dev.onProgress((event) => {
    if (!event) return;
    if (event.phase === "error") {
      showProgress("", null);
      showError(event.message || "Error durante la operación");
      return;
    }
    showProgress(event.message || "En curso…", event.percent);
    if (event.percent >= 100) {
      clearProgressSoon();
    }
  });
}

setupEvents();
refresh();
