const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const zlib = require("node:zlib");

const { extractTarGzSafe, normalizeEntryPath, sha256Hex } = require("./archive");

function makeTarHeader(name, size, typeFlag = 0x30, mode = 0o644) {
  const h = Buffer.alloc(512, 0);
  h.write(name, 0, Math.min(name.length, 100), "utf8");
  h.write(mode.toString(8).padStart(7, "0") + "\0", 100, 8, "ascii");
  h.write("0000000\0", 108, 8, "ascii");
  h.write("0000000\0", 116, 8, "ascii");
  h.write(size.toString(8).padStart(11, "0") + "\0", 124, 12, "ascii");
  h.write("00000000000\0", 136, 12, "ascii");
  h.fill(0x20, 148, 156);
  h[156] = typeFlag;
  h.write("ustar\0", 257, 6, "ascii");
  h.write("00", 263, 2, "ascii");
  let sum = 0;
  for (let i = 0; i < 512; i++) sum += h[i];
  h.write(sum.toString(8).padStart(6, "0") + "\0 ", 148, 8, "ascii");
  return h;
}

function makeTarGz(entries) {
  const parts = [];
  for (const e of entries) {
    const data = e.content ? Buffer.from(e.content, "utf8") : Buffer.alloc(0);
    parts.push(makeTarHeader(e.name, data.length, e.typeFlag ?? 0x30, e.mode ?? 0o644));
    if (data.length > 0) {
      parts.push(data);
      const pad = (512 - (data.length % 512)) % 512;
      if (pad > 0) parts.push(Buffer.alloc(pad, 0));
    }
  }
  parts.push(Buffer.alloc(1024, 0));
  return zlib.gzipSync(Buffer.concat(parts));
}

test("extractTarGzSafe extracts valid regular files and directories", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dory-dev-arch-"));
  try {
    const gz = makeTarGz([
      { name: "build/", typeFlag: 0x35, mode: 0o755 },
      { name: "main.js", content: "console.log('ok');\n" },
      { name: "build/icon.png", content: "pngdata" },
    ]);
    const res = extractTarGzSafe(gz, dir);
    assert.equal(res.filesWritten, 2);
    assert.equal(fs.readFileSync(path.join(dir, "main.js"), "utf8"), "console.log('ok');\n");
    assert.equal(fs.readFileSync(path.join(dir, "build/icon.png"), "utf8"), "pngdata");
    assert.equal(sha256Hex(gz).length, 64);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("extractTarGzSafe rejects symlinks, hardlinks, absolute paths and '..'", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dory-dev-arch-bad-"));
  try {
    assert.throws(() => extractTarGzSafe(makeTarGz([{ name: "link", typeFlag: 0x32 }]), dir), /Tipo de entrada/);
    assert.throws(() => extractTarGzSafe(makeTarGz([{ name: "hlink", typeFlag: 0x31 }]), dir), /Tipo de entrada/);
    assert.throws(() => extractTarGzSafe(makeTarGz([{ name: "../escape.js", content: "x" }]), dir), /\.\./);
    assert.throws(() => extractTarGzSafe(makeTarGz([{ name: "/etc/passwd", content: "x" }]), dir), /absoluta/);
    assert.throws(() => normalizeEntryPath("a\\b"), /no permitida/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
