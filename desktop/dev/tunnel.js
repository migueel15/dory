// TLS certificate pinning, minimal RFC 6455 WebSocket client over node:tls,
// and local TCP loopback tunnel manager with backpressure support.
const crypto = require("node:crypto");
const net = require("node:net");
const tls = require("node:tls");

const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

function pinOfCert(cert) {
  if (!cert || !cert.raw) return "";
  const x509 = new crypto.X509Certificate(cert.raw);
  const spki = x509.publicKey.export({ type: "spki", format: "der" });
  return crypto.createHash("sha256").update(spki).digest("base64url");
}

function parseAddress(address) {
  const raw = String(address || "").replace(/^https?:\/\//, "").replace(/^wss?:\/\//, "").replace(/\/+$/, "");
  const idx = raw.lastIndexOf(":");
  if (idx === -1) return { host: raw, port: 443 };
  return {
    host: raw.slice(0, idx).replace(/^\[|\]$/g, ""),
    port: Number(raw.slice(idx + 1)) || 443,
  };
}

function pairProof(code, pin) {
  return crypto.createHmac("sha256", String(code)).update(`${pin}|device`).digest("hex");
}

function encodeWsFrame(opcode, payload, masked = true) {
  const data = Buffer.isBuffer(payload) ? payload : Buffer.from(payload || "");
  const len = data.length;
  let headerLen = 2;
  if (len >= 126 && len < 65536) headerLen = 4;
  else if (len >= 65536) headerLen = 10;

  const maskLen = masked ? 4 : 0;
  const out = Buffer.allocUnsafe(headerLen + maskLen + len);
  out[0] = 0x80 | (opcode & 0x0f);

  const maskBit = masked ? 0x80 : 0;
  if (len < 126) {
    out[1] = maskBit | len;
  } else if (len < 65536) {
    out[1] = maskBit | 126;
    out.writeUInt16BE(len, 2);
  } else {
    out[1] = maskBit | 127;
    out.writeBigUInt64BE(BigInt(len), 2);
  }

  let bodyOffset = headerLen;
  if (masked) {
    const mask = crypto.randomBytes(4);
    mask.copy(out, bodyOffset);
    bodyOffset += 4;
    for (let i = 0; i < len; i++) {
      out[bodyOffset + i] = data[i] ^ mask[i & 3];
    }
  } else {
    data.copy(out, bodyOffset);
  }
  return out;
}

function createWsDecoder(onFrame) {
  let buffer = Buffer.alloc(0);
  let fragments = [];
  let fragOpcode = 0;

  return function push(chunk) {
    if (!chunk || chunk.length === 0) return;
    buffer = buffer.length === 0 ? chunk : Buffer.concat([buffer, chunk]);

    while (buffer.length >= 2) {
      const b0 = buffer[0];
      const b1 = buffer[1];
      const fin = (b0 & 0x80) !== 0;
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let len = b1 & 0x7f;
      let offset = 2;

      if (len === 126) {
        if (buffer.length < offset + 2) return;
        len = buffer.readUInt16BE(offset);
        offset += 2;
      } else if (len === 127) {
        if (buffer.length < offset + 8) return;
        const big = buffer.readBigUInt64BE(offset);
        if (big > BigInt(Number.MAX_SAFE_INTEGER)) {
          throw new Error("Trama WebSocket demasiado grande");
        }
        len = Number(big);
        offset += 8;
      }

      if (masked) {
        if (buffer.length < offset + 4) return;
        offset += 4;
      }
      if (buffer.length < offset + len) return;

      let payload = buffer.subarray(offset, offset + len);
      if (masked) {
        const mask = buffer.subarray(offset - 4, offset);
        payload = Buffer.from(payload);
        for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i & 3];
      }
      buffer = buffer.subarray(offset + len);

      if (opcode >= 0x08) {
        onFrame(opcode, payload);
        continue;
      }

      if (opcode !== 0) {
        fragOpcode = opcode;
        fragments = [payload];
      } else {
        fragments.push(payload);
      }

      if (fin) {
        const full = fragments.length === 1 ? fragments[0] : Buffer.concat(fragments);
        const op = fragOpcode;
        fragments = [];
        fragOpcode = 0;
        onFrame(op, full);
      }
    }
  };
}

function connectPinnedTls({ address, pin, timeoutMs = 8000 }) {
  const { host, port } = parseAddress(address);
  return new Promise((resolve, reject) => {
    let settled = false;
    const sock = tls.connect({
      host,
      port,
      rejectUnauthorized: false,
    });
    sock.setTimeout(timeoutMs, () => {
      if (!settled) {
        settled = true;
        sock.destroy(new Error("Tiempo de espera agotado al conectar con el nodo"));
      }
    });
    sock.once("secureConnect", () => {
      sock.setTimeout(0);
      const seenPin = pinOfCert(sock.getPeerCertificate(false));
      if (!seenPin) {
        settled = true;
        sock.destroy();
        reject(new Error("El nodo no presentó certificado TLS"));
        return;
      }
      if (pin && seenPin !== pin) {
        settled = true;
        sock.destroy();
        reject(new Error("La clave del nodo no coincide con la emparejada"));
        return;
      }
      settled = true;
      resolve({ socket: sock, pin: seenPin });
    });
    sock.once("error", (err) => {
      if (!settled) {
        settled = true;
        reject(err);
      }
    });
  });
}

async function openTunnelWebSocket({ address, pin, token, threadId, port, timeoutMs = 8000 }) {
  const { host } = parseAddress(address);
  const { socket } = await connectPinnedTls({ address, pin, timeoutMs });
  const key = crypto.randomBytes(16).toString("base64");
  const expectedAccept = crypto.createHash("sha1").update(key + WS_GUID).digest("base64");
  const reqPath = `/api/threads/${encodeURIComponent(threadId)}/browser/tunnel?port=${encodeURIComponent(port)}`;

  return new Promise((resolve, reject) => {
    let upgraded = false;
    let head = Buffer.alloc(0);

    const onError = (err) => {
      if (!upgraded) reject(err);
    };
    socket.once("error", onError);

    const onData = (chunk) => {
      if (upgraded) return;
      head = Buffer.concat([head, chunk]);
      const sep = head.indexOf("\r\n\r\n");
      if (sep === -1) {
        if (head.length > 16384) {
          socket.destroy();
          reject(new Error("Cabecera de actualización WebSocket demasiado grande"));
        }
        return;
      }
      const headerText = head.subarray(0, sep).toString("latin1");
      const rest = head.subarray(sep + 4);
      const lines = headerText.split("\r\n");
      const statusLine = lines[0] || "";
      if (!statusLine.includes(" 101 ")) {
        socket.destroy();
        reject(new Error(`El túnel rechazó la conexión: ${statusLine}`));
        return;
      }
      const headers = {};
      for (let i = 1; i < lines.length; i++) {
        const colon = lines[i].indexOf(":");
        if (colon > 0) {
          headers[lines[i].slice(0, colon).trim().toLowerCase()] = lines[i].slice(colon + 1).trim();
        }
      }
      if (headers["sec-websocket-accept"] !== expectedAccept) {
        socket.destroy();
        reject(new Error("Respuesta Sec-WebSocket-Accept inválida"));
        return;
      }

      upgraded = true;
      socket.removeListener("data", onData);
      socket.removeListener("error", onError);
      resolve({ socket, leftover: rest });
    };

    socket.on("data", onData);
    const req = [
      `GET ${reqPath} HTTP/1.1`,
      `Host: ${host}`,
      `Upgrade: websocket`,
      `Connection: Upgrade`,
      `Sec-WebSocket-Key: ${key}`,
      `Sec-WebSocket-Version: 13`,
      `Authorization: Bearer ${token}`,
      "",
      "",
    ].join("\r\n");
    socket.write(req);
  });
}

/**
 * Starts a loopback TCP server on 127.0.0.1 that tunnels each connection
 * over a pinned WebSocket to the given node/thread/remotePort.
 */
async function startLocalTunnel({ address, pin, token, threadId, remotePort, localPort = 0 }) {
  const server = net.createServer((localSock) => {
    localSock.pause();
    openTunnelWebSocket({ address, pin, token, threadId, port: remotePort })
      .then(({ socket: wsSock, leftover }) => {
        const closeBoth = () => {
          if (!localSock.destroyed) localSock.destroy();
          if (!wsSock.destroyed) wsSock.destroy();
        };

        const decoder = createWsDecoder((opcode, payload) => {
          if (opcode === 0x08) {
            closeBoth();
          } else if (opcode === 0x09) {
            if (!wsSock.destroyed) wsSock.write(encodeWsFrame(0x0a, payload, true));
          } else if (opcode === 0x02 || opcode === 0x01) {
            if (!localSock.destroyed) {
              const ok = localSock.write(payload);
              if (!ok) wsSock.pause();
            }
          }
        });

        localSock.on("drain", () => {
          if (!wsSock.destroyed) wsSock.resume();
        });
        wsSock.on("drain", () => {
          if (!localSock.destroyed) localSock.resume();
        });

        localSock.on("data", (chunk) => {
          if (!wsSock.destroyed) {
            const ok = wsSock.write(encodeWsFrame(0x02, chunk, true));
            if (!ok) localSock.pause();
          }
        });
        wsSock.on("data", (chunk) => {
          try {
            decoder(chunk);
          } catch {
            closeBoth();
          }
        });

        localSock.on("end", () => {
          if (!wsSock.destroyed) wsSock.write(encodeWsFrame(0x08, Buffer.alloc(0), true));
        });
        localSock.on("close", closeBoth);
        wsSock.on("close", closeBoth);
        localSock.on("error", closeBoth);
        wsSock.on("error", closeBoth);

        if (leftover && leftover.length > 0) {
          try {
            decoder(leftover);
          } catch {
            closeBoth();
            return;
          }
        }
        if (!localSock.destroyed) localSock.resume();
      })
      .catch(() => {
        if (!localSock.destroyed) localSock.destroy();
      });
  });

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(localPort, "127.0.0.1", () => resolve());
  });

  const addr = server.address();
  return {
    port: addr.port,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

function decodeChunkedBody(buf) {
  const parts = [];
  let offset = 0;
  while (offset < buf.length) {
    const lineEnd = buf.indexOf("\r\n", offset);
    if (lineEnd === -1) break;
    const sizeLine = buf.subarray(offset, lineEnd).toString("latin1").split(";")[0].trim();
    const size = parseInt(sizeLine, 16);
    if (!Number.isFinite(size) || size < 0) {
      throw new Error("Respuesta HTTP chunked inválida");
    }
    offset = lineEnd + 2;
    if (size === 0) break;
    if (offset + size > buf.length) {
      throw new Error("Respuesta HTTP chunked truncada");
    }
    parts.push(buf.subarray(offset, offset + size));
    offset += size + 2;
  }
  return Buffer.concat(parts);
}

function parseHttpResponse(raw) {
  const sep = raw.indexOf("\r\n\r\n");
  if (sep === -1) throw new Error("Respuesta HTTP incompleta del nodo");
  const headText = raw.subarray(0, sep).toString("latin1");
  let body = raw.subarray(sep + 4);
  const lines = headText.split("\r\n");
  const statusMatch = (lines[0] || "").match(/\s(\d{3})\b/);
  const status = statusMatch ? Number(statusMatch[1]) : 0;
  const headers = {};
  for (let i = 1; i < lines.length; i += 1) {
    const idx = lines[i].indexOf(":");
    if (idx === -1) continue;
    const key = lines[i].slice(0, idx).trim().toLowerCase();
    const val = lines[i].slice(idx + 1).trim();
    headers[key] = headers[key] ? `${headers[key]}, ${val}` : val;
  }
  if ((headers["transfer-encoding"] || "").toLowerCase().includes("chunked")) {
    body = decodeChunkedBody(body);
  }
  return { status, headers, body };
}

module.exports = {
  pinOfCert,
  parseAddress,
  pairProof,
  encodeWsFrame,
  createWsDecoder,
  connectPinnedTls,
  openTunnelWebSocket,
  startLocalTunnel,
  decodeChunkedBody,
  parseHttpResponse,
};
