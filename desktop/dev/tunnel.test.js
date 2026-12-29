const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");

const {
  createWsDecoder,
  encodeWsFrame,
  pairProof,
  parseAddress,
  parseHttpResponse,
} = require("./tunnel");

test("WebSocket frame encode/decode handles masked, unmasked and fragmented frames", () => {
  const received = [];
  const decode = createWsDecoder((opcode, payload) => {
    received.push({ opcode, text: payload.toString("utf8") });
  });

  const maskedFrame = encodeWsFrame(0x02, Buffer.from("hola"), true);
  const unmaskedFrame = encodeWsFrame(0x02, Buffer.from("mundo"), false);
  const pingFrame = encodeWsFrame(0x09, Buffer.from("p"), false);

  // Split across arbitrary chunk boundaries.
  decode(maskedFrame.subarray(0, 3));
  decode(maskedFrame.subarray(3));
  decode(Buffer.concat([unmaskedFrame, pingFrame]));

  assert.deepEqual(received, [
    { opcode: 0x02, text: "hola" },
    { opcode: 0x02, text: "mundo" },
    { opcode: 0x09, text: "p" },
  ]);
});

test("parseAddress and pairProof match expected format", () => {
  assert.deepEqual(parseAddress("127.0.0.1:7720"), { host: "127.0.0.1", port: 7720 });
  assert.deepEqual(parseAddress("https://node.local:8443/"), { host: "node.local", port: 8443 });

  const expected = crypto.createHmac("sha256", "1234-5678").update("abc|device").digest("hex");
  assert.equal(pairProof("1234-5678", "abc"), expected);
});

test("parseHttpResponse decodes chunked and plain HTTP responses", () => {
  const chunked = Buffer.from(
    "HTTP/1.1 200 OK\r\n" +
      "Content-Type: application/json\r\n" +
      "Transfer-Encoding: chunked\r\n\r\n" +
      "c\r\n{\"threads\":[\r\n" +
      "2\r\n]}\r\n" +
      "0\r\n\r\n",
    "utf8"
  );
  const parsedChunked = parseHttpResponse(chunked);
  assert.equal(parsedChunked.status, 200);
  assert.deepEqual(JSON.parse(parsedChunked.body.toString("utf8")), { threads: [] });

  const plain = Buffer.from(
    "HTTP/1.1 201 Created\r\nContent-Length: 9\r\n\r\n{\"ok\":1}\n",
    "utf8"
  );
  const parsedPlain = parseHttpResponse(plain);
  assert.equal(parsedPlain.status, 201);
  assert.equal(parsedPlain.body.toString("utf8"), "{\"ok\":1}\n");
});
