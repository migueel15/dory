// Launcher of the Android app: lists paired environments, finds others on
// the local network (UDP beacon) or in the mesh of a paired one (Tailscale
// addresses included), pairs with a code and opens the chosen node.
const Dory = window.Capacitor.Plugins.Dory;
const KEY = "dory.environments";
const PORT = 7710;
const CAPTURE_NODE = "dory.capture-node";
const LAST_NODE = "dory.last-node";
const STARTUP_NODE = "dory.startup-node";
const AUTO_OPEN_TIMEOUT = 6_000;

// The system icons lie over this page: they follow its theme, as in the nodes.
const darkTheme = matchMedia("(prefers-color-scheme: dark)");
const showTheme = () => window.DoryAndroid?.pageTheme?.(darkTheme.matches);
showTheme();
darkTheme.addEventListener("change", showTheme);

let saved = JSON.parse(localStorage.getItem(KEY) || "[]");
let lastNode = localStorage.getItem(LAST_NODE) || "";
let startupNode = localStorage.getItem(STARTUP_NODE) || "";
let autoOpenCancel = null; // state of the automatic opening, null when idle
const online = new Map(); // id → reachable now
const localFound = new Map(); // id → anuncio reciente de la red local
const meshFound = new Map(); // nodo emparejado → última lista de pares conectados
const checkVersions = new Map();
let openingId = null;
const LOCAL_TTL = 30_000;
const MESH_TTL = 60_000;
const DISCOVERED_TTL = 75_000;

const $ = (id) => document.getElementById(id);

const { backspacePairCode, enterPairCodeDigit, pairCodeValue } = window.DoryPairCode;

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

let settingsPushed = false;
function showPage() {
  const settings = location.hash === "#settings";
  if (!settings) settingsPushed = false;
  if (settings) { cancelAutoOpen(); renderDictation(); }
  else $("voice-models").close();
  document.body.classList.toggle("settings", settings);
  $("home-view").hidden = settings;
  $("settings-view").hidden = !settings;
  $("open-settings").hidden = settings;
  $("back-home").hidden = !settings;
  $("page-title").textContent = settings ? "Ajustes" : "Dory";
  if (location.hash !== "#pair" && $("pair-dialog").open) $("pair-dialog").close();
}
$("open-settings").onclick = () => { settingsPushed = true; location.hash = "settings"; };
$("back-home").onclick = () => {
  if (settingsPushed) history.back();
  else { history.replaceState(null, "", location.pathname + location.search); showPage(); }
};
window.addEventListener("hashchange", showPage);
function openPair(environment) {
  cancelAutoOpen();
  $("pair").reset();
  pairCode.clear();
  $("error").textContent = "";
  $("address-field").hidden = Boolean(environment);
  $("address").value = environment ? environment.address : "";
  $("pair-title").textContent = environment ? `Emparejar ${environment.name}` : "Emparejar entorno";
  location.hash = "pair";
  $("pair-dialog").showModal();
  if (environment) pairCode.focus();
  else $("address").focus();
}
function closePair() {
  if (location.hash === "#pair") history.back();
  else if ($("pair-dialog").open) $("pair-dialog").close();
}
$("pair-manual").onclick = () => openPair(null);
$("pair-close").onclick = closePair;
$("pair-dialog").addEventListener("cancel", event => { event.preventDefault(); closePair(); });
const pairCode = createPairCodeInput($("code"), "Código de emparejamiento");


let captureNode = localStorage.getItem(CAPTURE_NODE) || "";
let settingsSaved = Promise.resolve(true);

function saveCaptureSettings() {
  const nodes = saved.map(node => ({ ...node }));
  const destination = captureNode;
  settingsSaved = settingsSaved.then(async () => {
    const error = $("capture-error");
    try {
      await Dory.saveCaptureSettings({ nodes, destination });
      error.hidden = true;
      return true;
    } catch (e) {
      error.textContent = e.message || "No se pudieron guardar los ajustes de dictado.";
      error.hidden = false;
      return false;
    }
  });
}

function store() {
  if (!saved.some(node => node.id === captureNode)) captureNode = "";
  if (startupNode && startupNode !== "list" && !saved.some(node => node.id === startupNode)) startupNode = "";
  if (lastNode && !saved.some(node => node.id === lastNode)) lastNode = "";
  localStorage.setItem(KEY, JSON.stringify(saved));
  localStorage.setItem(CAPTURE_NODE, captureNode);
  localStorage.setItem(STARTUP_NODE, startupNode);
  if (lastNode) localStorage.setItem(LAST_NODE, lastNode);
  else localStorage.removeItem(LAST_NODE);
  saveCaptureSettings();
}

$("choose-assistant").onclick = async () => {
  try {
    await Dory.openAssistantSettings();
  } catch (error) {
    $("capture-error").textContent = error.message || "No se pudo abrir la configuración del asistente.";
    $("capture-error").hidden = false;
  }
};

// The newest android-N release that publishes its APK with a SHA-256.
// Desktop nightlies share the list, so up to three pages are read.
async function latestAndroidRelease() {
  for (let page = 1; page <= 3; page++) {
    const response = await fetch(`https://api.github.com/repos/migueel15/dory/releases?per_page=100&page=${page}`);
    if (!response.ok) throw new Error(`GitHub respondió ${response.status}`);
    const releases = await response.json();
    for (const release of releases) {
      const match = /^android-(\d+)-\d+$/.exec(release.tag_name);
      const asset = match && (release.assets || []).find(a => a.name === "dory-android.apk");
      const sha256 = asset && /^sha256:([0-9a-f]{64})$/.exec(asset.digest || "");
      if (sha256) return { build: Number(match[1]), tag: release.tag_name, sha256: sha256[1] };
    }
    if (releases.length < 100) break;
  }
  return null;
}

let update = null;
let updating = false;

function updateStatus(text) {
  $("update-status").textContent = text;
  $("update-status").hidden = !text;
}

async function startUpdate() {
  if (!update || updating) return;
  updating = true;
  $("update-app").disabled = $("update-banner-action").disabled = true;
  try {
    updateStatus("Preparando descarga…");
    await Dory.downloadUpdate({ tag: update.tag, sha256: update.sha256 });
    const { needsPermission } = await Dory.installUpdate({ tag: update.tag });
    updateStatus(needsPermission
      ? "Permite que Dory instale aplicaciones y vuelve a pulsar Instalar."
      : "Confirma la instalación en Android. Dory se cerrará al terminar.");
    $("update-app").textContent = $("update-banner-action").textContent = "Instalar";
  } catch (error) {
    updateStatus(error.message || "No se pudo actualizar.");
    $("update-app").textContent = $("update-banner-action").textContent = "Reintentar";
  } finally {
    updating = false;
    $("update-app").disabled = $("update-banner-action").disabled = false;
  }
}
$("update-app").onclick = startUpdate;
$("update-banner-action").onclick = () => {
  if (location.hash !== "#settings") { settingsPushed = true; location.hash = "settings"; }
  startUpdate();
};
Dory.addListener("updateProgress", ({ done, total }) => {
  const mb = (n) => (n / 1048576).toFixed(1);
  updateStatus(total > 0 ? `Descargando ${mb(done)} de ${mb(total)} MB · ${Math.floor(100 * done / total)}%` : `Descargando ${mb(done)} MB`);
});

async function showVersion() {
  const out = $("app-version");
  let installed;
  try {
    installed = await Dory.appVersion();
    out.textContent = `${installed.name}`;
  } catch {
    out.textContent = "No se pudo leer la versión instalada.";
    return;
  }
  if (!installed.updatable) return;
  try {
    const latest = await latestAndroidRelease();
    if (!latest) return;
    if (latest.build <= Number(installed.build)) { out.textContent += " · Al día"; return; }
    update = latest;
    out.textContent += ` · Disponible: android-${latest.build}`;
    $("update-app").hidden = false;
    $("update-banner").hidden = false;
  } catch {
    out.textContent += " · No se pudo consultar GitHub";
  }
}
showVersion();

$("capture-node").onchange = (event) => {
  captureNode = event.target.value;
  store();
};
$("startup-node").onchange = (event) => {
  startupNode = event.target.value;
  store();
};
$("boot-cancel").onclick = cancelAutoOpen;
let voiceModels = null;
let voiceModelBusy = false;
let editingDictation = false;

async function refreshVoiceModels() {
  try {
    voiceModels = await Dory.assistantModels();
    const local = voiceChoices(true).find(choice => choice.id === voiceModels.dictation);
    const assistant = voiceChoices(false).find(choice => choice.id === voiceModels.selected);
    $("selected-model").textContent = assistant?.name || "Android";
    $("dictation-model").textContent = !local || local.unavailable ? "No disponible" : local.name;
    renderDictation();
    renderVoiceModels();
  } catch (error) {
    $("voice-model-status").textContent = error.message || "No se pudieron cargar los modelos.";
  }
}

function openVoiceModels(dictation) {
  editingDictation = dictation;
  $("voice-title").textContent = dictation ? "Modelo de transcripción local" : "Modelo del asistente";
  if (!voiceModelBusy) $("voice-model-status").textContent = "";
  if (voiceModels) renderVoiceModels();
  else refreshVoiceModels();
  $("voice-models").showModal();
}

$("open-models").onclick = () => openVoiceModels(false);
$("open-dictation-models").onclick = () => openVoiceModels(true);
$("close-models").onclick = () => $("voice-models").close();

async function showNodeModel(node, hint) {
  const get = async path => JSON.parse((await Dory.get({ address: node.address, pin: node.pin, token: node.token, path })).body);
  try {
    const [settings, catalog] = await Promise.all([get("/api/nodes/local/settings"), get("/api/dictation/models")]);
    if (!node.dictateOnNode) return;
    const model = catalog.models.find(item => item.id === settings.input?.dictation?.model && item.status === "installed");
    hint.textContent = !model ? "Sin modelo disponible" : model.origin === "remote" ? "Servidor externo · " + model.name : model.name;
  } catch {
    if (node.dictateOnNode) hint.textContent = "No se pudo consultar el modelo";
  }
}

function renderDictation() {
  const local = $("dictation-model").textContent;
  $("dictation-hint").textContent = saved.length
    ? "Con «Nodo», el audio se envía al entorno abierto. Si falla, el móvil transcribe solo ese dictado."
    : "Empareja un entorno para elegir dónde transcribir.";
  $("dictation-nodes").replaceChildren(...saved.map(node => {
    const row = el("div", "row");
    const name = node.name || node.address;
    const label = el("div", null, name);
    const hint = el("small");
    label.append(hint);
    const picker = el("div", "picker");
    picker.setAttribute("role", "group");
    picker.setAttribute("aria-label", "Transcribir en " + name);
    const update = () => {
      hint.textContent = node.dictateOnNode ? "Modelo del nodo" : local;
      if (node.dictateOnNode && location.hash === "#settings") showNodeModel(node, hint);
      for (const button of picker.children) {
        button.setAttribute("aria-pressed", (button.value === "node") === !!node.dictateOnNode);
      }
    };
    for (const [value, text] of [["mobile", "Móvil"], ["node", "Nodo"]]) {
      const button = el("button", null, text);
      button.value = value;
      button.onclick = () => {
        node.dictateOnNode = value === "node";
        update();
        store();
      };
      picker.append(button);
    }
    update();
    row.append(label, picker);
    return row;
  }));
}

function voiceChoices(dictation) {
  const choices = dictation ? [{
    id: "ml-kit", name: "ML Kit", installed: true, unavailable: !voiceModels.mlKitSupported,
    description: voiceModels.mlKitSupported ? "Texto en directo · Se prepara al dictar por primera vez" : "Requiere Android 12 o posterior",
  }] : [
    { id: "android", name: "Android", description: "Reconocedor del sistema", installed: true },
  ];
  if (!voiceModels.supported) return choices;
  if (!dictation) choices.push(
    { id: "tiny", name: "Moonshine Tiny", description: "Modelo local ligero · español", installed: voiceModels.tiny },
    { id: "small", name: "Moonshine Small", description: "Modelo local · español", installed: voiceModels.small },
  );
  choices.push({ id: "cohere-nano", name: "Cohere Nano", description: "Texto al terminar · 14 idiomas · 450M", installed: voiceModels.cohereNano });
  return choices;
}

function renderVoiceModels() {
  const dictation = editingDictation;
  const selected = dictation ? voiceModels.dictation : voiceModels.selected;
  $("voice-model-list").replaceChildren(...voiceChoices(dictation).map(choice => {
    const row = el("li");
    const text = el("div", "grow");
    text.append(el("div", "name", choice.name), el("div", "model-description", choice.description));
    row.append(text);
    const active = choice.installed && choice.id === selected;
    const button = el("button", "model-action", choice.unavailable ? "No disponible" : active ? "Activo" : choice.installed ? "Activar" : "Descargar");
    button.disabled = voiceModelBusy || active || choice.unavailable;
    button.onclick = async () => {
      voiceModelBusy = true;
      renderVoiceModels();
      try {
        if (choice.installed) {
          await Dory.selectAssistantModel({ model: choice.id, dictation });
          if (dictation === editingDictation) $("voice-model-status").textContent = choice.name + " activado.";
        } else {
          $("voice-model-status").textContent = "Preparando descarga…";
          await Dory.downloadAssistantModel({ model: choice.id });
          $("voice-model-status").textContent = choice.name + " descargado. Puedes activarlo.";
        }
        await refreshVoiceModels();
      } catch (error) {
        $("voice-model-status").textContent = error.message || "No se pudo completar la operación.";
      } finally {
        voiceModelBusy = false;
        renderVoiceModels();
      }
    };
    row.append(button);
    return row;
  }));
}

Dory.addListener("assistantModelProgress", progress => {
  const fraction = progress.percent >= 0 ? ` · ${progress.percent}%` : "";
  $("voice-model-status").textContent = `Descargando archivo ${progress.file} de ${progress.files}${fraction}`;
});
refreshVoiceModels();

const withPort = (a) => (/:\d+$/.test(a) || a.startsWith("[") ? a : `${a}:${PORT}`);

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}

function render() {
  const list = $("saved");
  list.replaceChildren();
  // Development nodes enter on their own and come and go: only the live ones show.
  const visible = saved.filter((env) => !env.dev || online.get(env.id));
  $("none").hidden = visible.length > 0;
  for (const env of visible) {
    const li = el("li", openingId === env.id ? "opening" : null);
    li.append(el("span", "dot" + (online.get(env.id) ? " on" : "")));
    const text = el("div", "grow");
    text.append(el("div", "name", env.name), el("div", "sub", openingId === env.id ? "Conectando…" : env.address));
    li.append(text);
    const forget = el("button", "forget", "Olvidar");
    forget.onclick = (e) => {
      e.stopPropagation();
      if (!confirm(`¿Olvidar ${env.name}? Tendrás que emparejarlo de nuevo.`)) return;
      Dory.forget({ address: env.address });
      saved = saved.filter((s) => s.id !== env.id);
      meshFound.delete(env.id);
      store();
      render();
    };
    li.append(forget);
    li.onclick = () => {
      cancelAutoOpen();
      open(env);
    };
    list.append(li);
  }
  if ($("dictation-nodes").childElementCount !== saved.length) renderDictation();
  $("capture-setting").hidden = saved.length < 2;
  const captureSelect = $("capture-node");
  const placeholder = el("option", null, "Elige el nodo");
  placeholder.value = "";
  captureSelect.replaceChildren(placeholder, ...saved.map(node => {
    const option = el("option", null, node.name || node.address);
    option.value = node.id;
    return option;
  }));
  captureSelect.value = captureNode;

  $("startup-setting").hidden = saved.length === 0;
  const startupSelect = $("startup-node");
  const lastOption = el("option", null, "Último nodo usado");
  lastOption.value = "";
  const listOption = el("option", null, "Mostrar la lista de entornos");
  listOption.value = "list";
  startupSelect.replaceChildren(lastOption, ...saved.map(node => {
    const option = el("option", null, node.name || node.address);
    option.value = node.id;
    return option;
  }), listOption);
  startupSelect.value = startupNode;

  const now = Date.now();
  const found = new Map();
  for (const source of meshFound.values()) {
    if (now - source.at <= MESH_TTL) {
      for (const entry of source.peers) {
        if (!entry.expires || now <= entry.expires) found.set(entry.id, entry);
      }
    }
  }
  for (const [id, entry] of localFound) {
    if (now - entry.at <= LOCAL_TTL) found.set(id, entry);
    else localFound.delete(id);
  }
  const pending = [...found.values()].filter((f) => !saved.some((s) => s.id === f.id));
  $("found-none").hidden = pending.length > 0;
  $("found").replaceChildren(
    ...pending.map((f) => {
      const li = el("li");
      const text = el("div", "grow");
      text.append(el("div", "name", f.name), el("div", "sub", `${f.address} · ${f.via}`));
      li.append(el("span", "dot on"), text);
      li.onclick = () => openPair(f);
      return li;
    }),
  );
}

async function open(env) {
  if (openingId) return;
  openingId = env.id;
  $("open-error").textContent = "";
  render();
  try {
    if (!await settingsSaved) throw new Error($("capture-error").textContent);
    await Dory.open({ address: env.address, pin: env.pin, token: env.token });
  } catch (e) {
    openingId = null;
    render();
    $("open-error").textContent = `${env.name}: ${e.message}`;
    return;
  }
  lastNode = env.id;
  localStorage.setItem(LAST_NODE, lastNode);
}

// The launcher starts behind a boot screen (body.booting) while it may still
// open a node on its own, so the list never flashes before the node's interface.
function showLauncher() {
  document.body.classList.remove("booting");
}

function cancelAutoOpen() {
  const state = autoOpenCancel;
  autoOpenCancel = null;
  if (state) state.cancelled = true;
  showLauncher();
}

// probeAuto asks the node directly: check() drops its result when a newer
// check of the same node (a discovery beacon, the timer) overtakes it.
function probeAuto(env) {
  return Dory.get({ address: env.address, pin: env.pin, token: env.token, path: "/api/mesh" })
    .then(() => true, () => false);
}

const wait = (ms) => new Promise(resolve => setTimeout(resolve, ms));
const mayAutoOpen = () => !location.hash && saved.length > 0 && startupNode !== "list";

// Opens the preferred paired node once per app start. Its session request
// already tells whether it answers, so it opens without a probe; the others
// are probed meanwhile and the first that answers before the deadline opens.
async function autoOpen() {
  if (!mayAutoOpen()) return showLauncher();
  let allowed = false;
  try {
    allowed = (await Dory.takeAutoOpen()).open === true;
  } catch {
    allowed = false;
  }
  if (!allowed || !mayAutoOpen()) return showLauncher();

  const state = { cancelled: false };
  autoOpenCancel = state;
  const preferred = startupNode || lastNode;
  const first = saved.find(node => node.id === preferred) || saved[0];
  const rest = saved.filter(node => node !== first);
  const probes = new Map(rest.map(env => [env.id, probeAuto(env)]));
  const deadline = Date.now() + AUTO_OPEN_TIMEOUT;
  for (const env of [first, ...rest]) {
    if (state.cancelled) return;
    $("boot-status").textContent = `Conectando a ${env.name || env.address}…`;
    if (env !== first) {
      const left = deadline - Date.now();
      const reachable = left > 0 && await Promise.race([probes.get(env.id), wait(left).then(() => false)]);
      if (state.cancelled) return;
      if (!reachable) continue;
    }
    try {
      if (!await settingsSaved) break;
      if (state.cancelled) return;
      await Dory.open({ address: env.address, pin: env.pin, token: env.token, auto: true });
    } catch {
      if (state.cancelled) return;
      continue;
    }
    // The node's page replaces the launcher: keep the boot screen until then.
    lastNode = env.id;
    localStorage.setItem(LAST_NODE, lastNode);
    if (autoOpenCancel === state) autoOpenCancel = null;
    // Safety net: if the node page never replaces the launcher, show the list.
    setTimeout(showLauncher, 15_000);
    return;
  }
  if (autoOpenCancel === state) autoOpenCancel = null;
  $("open-error").textContent = "Ningún entorno respondió; elige uno de la lista.";
  showLauncher();
}

window.addEventListener("pageshow", (event) => {
  // Back from a node restored from the page cache: show the list, not the boot screen.
  if (event.persisted) showLauncher();
  if (openingId) {
    openingId = null;
    render();
  }
});

// check sees whether a paired node answers and learns the other nodes of its
// mesh, whose addresses also work from outside home through Tailscale.
async function check(env) {
  const version = (checkVersions.get(env.id) || 0) + 1;
  checkVersions.set(env.id, version);
  try {
    const { body } = await Dory.get({ address: env.address, pin: env.pin, token: env.token, path: "/api/mesh" });
    if (checkVersions.get(env.id) !== version || !saved.some(node => node.id === env.id)) return;
    const snapshot = JSON.parse(body);
    const peers = (snapshot.peers || [])
      .filter(peer => peer.connected === true && !peer.revoked && peer.address)
      .map(peer => {
        const host = peer.address.replace(/:\d+$/, "");
        return { id: peer.id, name: peer.name, address: withPort(host), via: `malla de ${env.name}` };
      });
    for (const node of snapshot.discovered || []) {
      const seen = Date.parse(node.seen);
      if (!node.id || !node.address || !Number.isFinite(seen) || Date.now() - seen > DISCOVERED_TTL) continue;
      const host = node.address.replace(/:\d+$/, "");
      peers.push({ id: node.id, name: node.name, address: withPort(host), via: `malla de ${env.name}`, expires: seen + DISCOVERED_TTL });
    }
    online.set(env.id, true);
    meshFound.set(env.id, { at: Date.now(), peers });
    // Pre-warm the web session cookie in the background so tapping this node opens immediately.
    Dory.warm({ address: env.address, pin: env.pin, token: env.token }).catch(() => {});
  } catch {
    if (checkVersions.get(env.id) !== version || !saved.some(node => node.id === env.id)) return;
    online.set(env.id, false);
    meshFound.delete(env.id);
  }
  render();
}

let refreshing = false;
let pullStart = null;
let pullDistance = 0;

async function refreshEnvironments() {
  if (refreshing) return;
  refreshing = true;
  const indicator = $("refresh-indicator");
  indicator.hidden = false;
  indicator.setAttribute("aria-label", "Actualizando entornos");
  indicator.classList.add("refreshing");
  $("refresh-icon").style.transform = "";
  try {
    await Promise.all([Promise.allSettled(saved.map(check)), new Promise(resolve => setTimeout(resolve, 700))]);
    render();
  } finally {
    refreshing = false;
    indicator.hidden = true;
    indicator.classList.remove("refreshing");
    indicator.setAttribute("aria-label", "Actualizar entornos");
  }
}

document.addEventListener("touchstart", event => {
  if (refreshing || location.hash || $("pair-dialog").open || window.scrollY > 0 || event.touches.length !== 1) return;
  pullStart = { x: event.touches[0].clientX, y: event.touches[0].clientY };
  pullDistance = 0;
}, { passive: true });

document.addEventListener("touchmove", event => {
  if (!pullStart || event.touches.length !== 1) return;
  const dx = event.touches[0].clientX - pullStart.x;
  const dy = event.touches[0].clientY - pullStart.y;
  if (dy < 0 || Math.abs(dx) > dy) {
    pullStart = null;
    $("refresh-indicator").hidden = true;
    return;
  }
  if (dy < 12) return;
  event.preventDefault();
  pullDistance = dy;
  const indicator = $("refresh-indicator");
  indicator.hidden = false;
  indicator.setAttribute("aria-label", dy >= 72 ? "Suelta para actualizar" : "Desliza para actualizar");
  $("refresh-icon").style.transform = `rotate(${Math.min(dy / 72, 1) * 270}deg)`;
}, { passive: false });

function endPull() {
  if (!pullStart) return;
  pullStart = null;
  if (pullDistance >= 72) refreshEnvironments();
  else if (!refreshing) $("refresh-indicator").hidden = true;
  pullDistance = 0;
}
document.addEventListener("touchend", endPull, { passive: true });
document.addEventListener("touchcancel", () => {
  pullStart = null;
  pullDistance = 0;
  if (!refreshing) $("refresh-indicator").hidden = true;
}, { passive: true });

async function pairWith(address, code) {
  const env = await Dory.pair({ address, code });
  saved = [...saved.filter((s) => s.id !== env.id), env];
  store();
  online.set(env.id, true);
  render();
  return env;
}

async function pairFromLink() {
  let link;
  try {
    link = await Dory.takePairLink();
  } catch {
    return false;
  }
  if (!link || !link.address || !link.code) return false;
  showLauncher();
  try {
    const env = await pairWith(link.address, link.code);
    open(env);
  } catch (err) {
    $("open-error").textContent = err.message;
  }
  return true;
}

$("pair").onsubmit = async (e) => {
  e.preventDefault();
  const button = $("pair-submit");
  button.disabled = true;
  $("error").textContent = "";
  try {
    const env = await pairWith(withPort($("address").value.trim()), pairCode.value());
    $("address").value = "";
    pairCode.clear();
    closePair();
    check(env);
  } catch (err) {
    $("error").textContent = err.message;
  } finally {
    button.disabled = false;
  }
};

Dory.addListener("found", (f) => {
  const known = saved.find((s) => s.id === f.id);
  if (known) {
    // A paired node changed its address (DHCP): follow it.
    if (known.address !== f.address) {
      known.address = f.address;
      store();
      check(known);
    }
    if (!online.get(known.id)) check(known);
    return;
  }
  localFound.set(f.id, { ...f, via: "red local", at: Date.now() });
  render();
});

showPage();
store();
render();
Dory.startDiscovery();
saved.forEach(check);
setInterval(() => saved.forEach(check), 30_000);
setInterval(render, 5_000);
(async () => {
  try {
    if (await pairFromLink()) return;
    await autoOpen();
  } catch {
    showLauncher();
  }
})();
