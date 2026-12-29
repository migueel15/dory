import {
  groupThreadsByNode,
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

function renderList() {
  const visible = filterItems(state.items, state.query);
  els.list.innerHTML = "";

  if (visible.length === 0) {
    els.emptyMsg.textContent = state.query
      ? "Ninguna funcionalidad coincide con la búsqueda."
      : "No hay funcionalidades en desarrollo.";
    els.emptyMsg.hidden = false;
    return;
  }

  els.emptyMsg.hidden = true;

  for (const item of visible) {
    const li = document.createElement("li");
    li.className = "item-row";

    const mainBtn = document.createElement("button");
    mainBtn.type = "button";
    mainBtn.className = "item-main";
    mainBtn.addEventListener("click", () => handlePrimaryAction(item));

    const text = document.createElement("div");
    text.className = "item-text";

    const title = document.createElement("div");
    title.className = "item-title";
    title.textContent = item.title;
    text.appendChild(title);

    const meta = document.createElement("div");
    meta.className = "item-meta";

    const nodeSpan = document.createElement("span");
    nodeSpan.textContent = item.nodeName;
    meta.appendChild(nodeSpan);

    if (item.branch) {
      const branchSpan = document.createElement("span");
      branchSpan.className = "item-branch";
      branchSpan.textContent = item.branch;
      meta.appendChild(branchSpan);
    }

    if (item.threads.length > 1) {
      const countSpan = document.createElement("span");
      countSpan.textContent = `${item.threads.length} hilos`;
      meta.appendChild(countSpan);
    }

    text.appendChild(meta);

    if (item.state === "failed" && item.error) {
      const errSpan = document.createElement("div");
      errSpan.className = "error";
      errSpan.textContent = item.error;
      text.appendChild(errSpan);
    }

    const badge = document.createElement("span");
    badge.className = `item-badge ${item.state}`;
    if (item.state === "starting") {
      const spinner = document.createElement("span");
      spinner.className = "spinner";
      badge.appendChild(spinner);
    } else {
      const dot = document.createElement("span");
      dot.className = "dot";
      badge.appendChild(dot);
    }
    badge.appendChild(document.createTextNode(item.stateLabel));

    mainBtn.appendChild(text);
    mainBtn.appendChild(badge);
    li.appendChild(mainBtn);

    if (dev.platform === "android" && item.changes && item.changes.mobile && item.connected) {
      const installBtn = document.createElement("button");
      installBtn.type = "button";
      installBtn.className = "item-action";
      installBtn.textContent = "Instalar y abrir";
      installBtn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        startAndRun(item, "install");
      });
      li.appendChild(installBtn);
    }

    const menuBtn = document.createElement("button");
    menuBtn.type = "button";
    menuBtn.className = "icon-button item-menu-btn";
    menuBtn.title = "Más acciones";
    menuBtn.setAttribute("aria-label", `Acciones de ${item.title}`);
    menuBtn.innerHTML =
      '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="5" r="1.5"/><circle cx="12" cy="12" r="1.5"/><circle cx="12" cy="19" r="1.5"/></svg>';
    menuBtn.addEventListener("click", () => openRowMenu(item));
    li.appendChild(menuBtn);

    els.list.appendChild(li);
  }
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

function wantsInstall(item) {
  return dev.platform === "android" && Boolean(item.changes && item.changes.mobile);
}

async function handlePrimaryAction(item) {
  await startAndRun(item, wantsInstall(item) ? "install" : "open");
}

async function runWhenReady(item, mode) {
  const request = {
    nodeId: item.nodeId,
    threadId: item.primaryThread.id,
    worktree: item.worktree.id,
    title: item.title,
  };
  try {
    showProgress(mode === "install" ? "Instalando Dory Prueba…" : "Abriendo entorno…", null);
    await dev[mode](request);
    clearProgressSoon(1200);
  } catch (err) {
    showProgress("", null);
    showError(err.message);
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
    showProgress("Arrancando entorno…", null);
    const res = await dev.hub({
      nodeId: item.nodeId,
      threadId: item.primaryThread.id,
      method: "POST",
      path: `/v1/worktrees/${encodeURIComponent(item.worktree.id)}/open`,
    });

    if (res && res.status === 202) {
      state.waiting = { key: item.key, mode };
      await refresh({ silent: true });
      return;
    }

    showProgress("", null);
    const errBody = res && res.body && res.body.error;
    if (errBody && errBody.code === "low_memory") {
      openLowMemoryDialog(item, mode, errBody.running || []);
      return;
    }
    showError((errBody && errBody.message) || "No se pudo arrancar el entorno.");
  } catch (err) {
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
  els.menuSub.textContent = [item.nodeName, item.branch, item.stateLabel].filter(Boolean).join(" · ");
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

  if (dev.platform === "android" && item.changes && item.changes.mobile && item.connected) {
    addAction("Abrir en Dory Dev", () => startAndRun(item, "open"));
  }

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

async function handlePairSubmit(addressInput, codeInput, errorEl, onDone) {
  errorEl.hidden = true;
  try {
    await dev.pair({
      address: addressInput.value.trim(),
      code: codeInput.value.trim(),
    });
    addressInput.value = "";
    codeInput.value = "";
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

  els.pairForm.addEventListener("submit", (ev) => {
    ev.preventDefault();
    handlePairSubmit(els.pairAddress, els.pairCode, els.pairError);
  });

  els.settingsPairForm.addEventListener("submit", (ev) => {
    ev.preventDefault();
    handlePairSubmit(els.settingsAddress, els.settingsCode, els.settingsPairError, renderNodesList);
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
