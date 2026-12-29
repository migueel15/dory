// Storage for paired Dory Dev nodes. Uses Electron safeStorage to encrypt
// tokens when available, and falls back to mode 0600 JSON on headless systems.
const fs = require("node:fs");
const path = require("node:path");

function defaultSafeStorage() {
  try {
    const { safeStorage } = require("electron");
    if (safeStorage && typeof safeStorage.isEncryptionAvailable === "function") {
      return safeStorage;
    }
  } catch {}
  return null;
}

class NodeStore {
  constructor(filePath, opts = {}) {
    this.filePath = filePath;
    this.safeStorage = opts.safeStorage !== undefined ? opts.safeStorage : defaultSafeStorage();
  }

  _canEncrypt() {
    try {
      return Boolean(this.safeStorage && this.safeStorage.isEncryptionAvailable());
    } catch {
      return false;
    }
  }

  _encrypt(value) {
    if (!value) return { encrypted: false, value: "" };
    if (this._canEncrypt()) {
      const buf = this.safeStorage.encryptString(value);
      return { encrypted: true, value: buf.toString("base64") };
    }
    return { encrypted: false, value };
  }

  _decrypt(entry) {
    if (!entry) return "";
    if (typeof entry === "string") return entry;
    if (!entry.value) return "";
    if (!entry.encrypted) return entry.value;
    if (!this._canEncrypt()) {
      throw new Error("El almacén seguro del sistema no está disponible para descifrar los tokens");
    }
    return this.safeStorage.decryptString(Buffer.from(entry.value, "base64"));
  }

  _readRaw() {
    try {
      const data = JSON.parse(fs.readFileSync(this.filePath, "utf8"));
      return Array.isArray(data.nodes) ? data.nodes : [];
    } catch (err) {
      if (err && err.code === "ENOENT") return [];
      throw new Error(`No se pudo leer el almacén de nodos: ${err.message}`);
    }
  }

  _writeRaw(nodes) {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true, mode: 0o700 });
    const tmp = `${this.filePath}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ nodes }, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, this.filePath);
  }

  list() {
    return this._readRaw().map((n) => ({
      id: n.id,
      name: n.name,
      address: n.address,
      pin: n.pin,
      token: this._decrypt(n.token),
      active: Boolean(n.active),
    }));
  }

  listPublic() {
    return this._readRaw().map((n) => ({
      id: n.id,
      name: n.name,
      address: n.address,
      active: Boolean(n.active),
    }));
  }

  get(id) {
    return this.list().find((n) => n.id === id) || null;
  }

  getActive() {
    const all = this.list();
    return all.find((n) => n.active) || all[0] || null;
  }

  upsert(node) {
    if (!node || !node.id || !node.address) {
      throw new Error("Faltan datos obligatorios del nodo");
    }
    const raw = this._readRaw();
    const hasActive = raw.some((n) => n.active && n.id !== node.id);
    const active = node.active !== undefined ? Boolean(node.active) : !hasActive;
    const record = {
      id: String(node.id),
      name: String(node.name || node.address),
      address: String(node.address),
      pin: String(node.pin || ""),
      token: this._encrypt(String(node.token || "")),
      active,
    };
    const next = active ? raw.map((n) => ({ ...n, active: false })) : raw.slice();
    const idx = next.findIndex((n) => n.id === record.id);
    if (idx >= 0) next[idx] = record;
    else next.push(record);
    this._writeRaw(next);
    return {
      id: record.id,
      name: record.name,
      address: record.address,
      active: record.active,
    };
  }

  remove(id) {
    const raw = this._readRaw();
    const next = raw.filter((n) => n.id !== id);
    if (next.length > 0 && !next.some((n) => n.active)) {
      next[0].active = true;
    }
    this._writeRaw(next);
  }
}

module.exports = { NodeStore };
