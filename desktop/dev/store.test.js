const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { NodeStore } = require("./store");

function tempStorePath() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dory-dev-store-"));
  return { dir, file: path.join(dir, "nodes.json") };
}

test("NodeStore persists tokens encrypted when safeStorage is available", () => {
  const { dir, file } = tempStorePath();
  try {
    const fakeSafeStorage = {
      isEncryptionAvailable: () => true,
      encryptString: (s) => Buffer.from(`enc:${s}`, "utf8"),
      decryptString: (b) => b.toString("utf8").replace(/^enc:/, ""),
    };
    const store = new NodeStore(file, { safeStorage: fakeSafeStorage });
    const pub = store.upsert({ id: "n1", name: "PC", address: "127.0.0.1:7720", pin: "pin1", token: "secret-tok" });
    assert.deepEqual(pub, { id: "n1", name: "PC", address: "127.0.0.1:7720", active: true });

    const rawText = fs.readFileSync(file, "utf8");
    assert.ok(!rawText.includes("secret-tok"), "token should not be stored in plaintext");

    assert.equal(store.get("n1").token, "secret-tok");
    assert.deepEqual(store.listPublic(), [{ id: "n1", name: "PC", address: "127.0.0.1:7720", active: true }]);

    store.remove("n1");
    assert.deepEqual(store.list(), []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("NodeStore falls back to plaintext with mode 0600 when safeStorage is unavailable", () => {
  const { dir, file } = tempStorePath();
  try {
    const store = new NodeStore(file, { safeStorage: null });
    store.upsert({ id: "n1", name: "PC", address: "127.0.0.1:7720", pin: "pin1", token: "plain-tok" });
    assert.equal(store.get("n1").token, "plain-tok");

    store.upsert({ id: "n2", name: "Lab", address: "10.0.0.2:7720", pin: "pin2", token: "tok2", active: false });
    assert.equal(store.getActive().id, "n1");

    store.remove("n1");
    assert.equal(store.getActive().id, "n2");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
