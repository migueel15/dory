// Safe tar.gz extraction for desktop worktree bundles. Rejects symlinks,
// hardlinks, devices, FIFOs, absolute paths, and traversal segments.
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const zlib = require("node:zlib");

function readString(buf, start, end) {
  let stop = start;
  while (stop < end && buf[stop] !== 0) stop++;
  return buf.subarray(start, stop).toString("utf8");
}

function readOctal(buf, start, end) {
  const s = readString(buf, start, end).trim();
  if (!s) return 0;
  const val = parseInt(s, 8);
  if (!Number.isFinite(val) || val < 0) {
    throw new Error("Tamaño inválido en el archivo tar");
  }
  return val;
}

function normalizeEntryPath(rawPath) {
  if (!rawPath || typeof rawPath !== "string") {
    throw new Error("Entrada sin nombre en el archivo");
  }
  if (rawPath.includes("\0") || rawPath.includes("\\")) {
    throw new Error(`Ruta no permitida en el archivo: ${rawPath}`);
  }
  if (path.isAbsolute(rawPath) || rawPath.startsWith("/")) {
    throw new Error(`Ruta absoluta no permitida en el archivo: ${rawPath}`);
  }
  const parts = rawPath.split("/").filter((p) => p !== "" && p !== ".");
  for (const part of parts) {
    if (part === "..") {
      throw new Error(`Ruta con '..' no permitida en el archivo: ${rawPath}`);
    }
  }
  return parts.join("/");
}

function resolveInside(rootDir, relPath) {
  const root = path.resolve(rootDir);
  const full = path.resolve(root, relPath);
  if (full !== root && !full.startsWith(root + path.sep)) {
    throw new Error(`La ruta sale de la carpeta destino: ${relPath}`);
  }
  return full;
}

function sha256Hex(buffer) {
  return crypto.createHash("sha256").update(buffer).digest("hex");
}

/**
 * Validates and extracts a gzipped tar buffer into destDir.
 * Only regular files ('0', '\0') and directories ('5') are accepted.
 */
function extractTarGzSafe(gzBuffer, destDir) {
  const tar = zlib.gunzipSync(gzBuffer);
  const root = path.resolve(destDir);
  fs.mkdirSync(root, { recursive: true });

  let offset = 0;
  let longName = null;
  let filesWritten = 0;

  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512);
    offset += 512;

    if (header.every((b) => b === 0)) break;

    const name = readString(header, 0, 100);
    const mode = readOctal(header, 100, 108);
    const size = readOctal(header, 124, 136);
    const typeFlag = header[156];
    const magic = readString(header, 257, 263);
    const prefix = magic.startsWith("ustar") ? readString(header, 345, 500) : "";

    const dataStart = offset;
    const dataEnd = dataStart + size;
    if (dataEnd > tar.length) {
      throw new Error("El archivo tar está truncado");
    }
    const paddedSize = Math.ceil(size / 512) * 512;
    offset += paddedSize;

    // GNU long name extension ('L').
    if (typeFlag === 0x4c) {
      longName = readString(tar, dataStart, dataEnd);
      continue;
    }

    const rawName = longName || (prefix ? `${prefix}/${name}` : name);
    longName = null;

    // Reject symlinks ('2'), hardlinks ('1'), char/block devices ('3'/'4'), FIFOs ('6'), etc.
    const isFile = typeFlag === 0 || typeFlag === 0x30; // '\0' or '0'
    const isDir = typeFlag === 0x35; // '5'
    if (!isFile && !isDir) {
      throw new Error(`Tipo de entrada no permitido en el archivo (${String.fromCharCode(typeFlag)}): ${rawName}`);
    }

    const relPath = normalizeEntryPath(rawName);
    if (!relPath) continue;

    const target = resolveInside(root, relPath);
    if (isDir) {
      fs.mkdirSync(target, { recursive: true });
      continue;
    }

    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, tar.subarray(dataStart, dataEnd), { mode: mode & 0o777 || 0o644 });
    filesWritten++;
  }

  return { filesWritten, destDir: root };
}

module.exports = {
  extractTarGzSafe,
  normalizeEntryPath,
  resolveInside,
  sha256Hex,
};
