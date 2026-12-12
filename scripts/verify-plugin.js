"use strict";

const assert = require("assert");
const crypto = require("crypto");
const fs = require("fs");
const http = require("http");
const path = require("path");
const { spawn } = require("child_process");

// 1. Regenerate static icons with latest renderer
require("./generate-assets");

// 2. Unit-test parseUsageJson with real Antigravity CLI JSON structure
const { parseUsageJson, formatResetCountdown } = require("../com.ulanzi.antigravityusage.ulanziPlugin/app/usage-provider");

const sampleJson = JSON.stringify({
  status: "SUCCESS",
  command: {
    name: "usage",
    data: {
      groups: [
        {
          name: "Gemini Models",
          buckets: [
            { id: "gemini-weekly", window: "weekly", remaining_fraction: 0.8573, reset_time: "2026-12-13T04:10:59Z" },
            { id: "gemini-5h", window: "5h", remaining_fraction: 0.7228, reset_time: "2026-12-12T23:08:22Z" },
          ],
        },
        {
          name: "Claude and GPT models",
          buckets: [
            { id: "3p-weekly", window: "weekly", remaining_fraction: 1 },
            { id: "3p-5h", window: "5h", remaining_fraction: 1 },
          ],
        },
      ],
    },
  },
});

const pools = parseUsageJson(sampleJson);
assert.strictEqual(pools.length, 2);
assert.strictEqual(pools[0].key, "gemini");
assert.strictEqual(Math.round(pools[0].primaryPct), 72);
assert.strictEqual(Math.round(pools[0].weeklyPct), 86);
assert.strictEqual(pools[1].key, "claude");
assert.strictEqual(pools[1].primaryPct, 100);
assert.ok(formatResetCountdown("2026-12-12T23:08:22Z", Date.parse("2026-12-12T19:06:00Z")).includes("4H"));

// 3. Integration test: Mock Ulanzi Studio WebSocket host <-> app/index.js
function encodeServerWsFrame(str) {
  const payload = Buffer.from(str, "utf8");
  const len = payload.length;
  let header;
  if (len < 126) {
    header = Buffer.from([0x81, len]);
  } else {
    header = Buffer.alloc(4);
    header[0] = 0x81;
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  }
  return Buffer.concat([header, payload]);
}

function decodeClientWsFrames(buf) {
  const messages = [];
  let offset = 0;
  while (offset + 2 <= buf.length) {
    const opcode = buf[offset] & 0x0f;
    const masked = (buf[offset + 1] & 0x80) !== 0;
    let len = buf[offset + 1] & 0x7f;
    let hdr = 2;
    if (len === 126) {
      if (offset + 4 > buf.length) break;
      len = buf.readUInt16BE(offset + 2);
      hdr = 4;
    }
    const maskLen = masked ? 4 : 0;
    if (offset + hdr + maskLen + len > buf.length) break;
    const payload = Buffer.from(buf.subarray(offset + hdr + maskLen, offset + hdr + maskLen + len));
    if (masked) {
      const mask = buf.subarray(offset + hdr, offset + hdr + 4);
      for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i & 3];
    }
    if (opcode === 1) messages.push(JSON.parse(payload.toString("utf8")));
    offset += hdr + maskLen + len;
  }
  return messages;
}

const server = http.createServer();
let child = null;

server.on("upgrade", (req, socket) => {
  const key = req.headers["sec-websocket-key"];
  const accept = crypto
    .createHash("sha1")
    .update(key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11")
    .digest("base64");
  socket.write(
    "HTTP/1.1 101 Switching Protocols\r\n" +
      "Upgrade: websocket\r\n" +
      "Connection: Upgrade\r\n" +
      `Sec-WebSocket-Accept: ${accept}\r\n\r\n`
  );

  let acc = Buffer.alloc(0);
  let sentAdd = false;

  socket.on("data", (chunk) => {
    acc = Buffer.concat([acc, chunk]);
    const msgs = decodeClientWsFrames(acc);
    for (const msg of msgs) {
      if (msg.cmd === "connected" && !sentAdd) {
        sentAdd = true;
        assert.strictEqual(msg.uuid, "com.ulanzi.ulanzideck.antigravityusage");
        socket.write(
          encodeServerWsFrame(
            JSON.stringify({
              uuid: "com.ulanzi.ulanzideck.antigravityusage.monitor",
              cmd: "add",
              key: "0_0",
              actionid: "act_1",
              param: { displayMode: "both", modelPool: "gemini" },
            })
          )
        );
      } else if (msg.cmd === "state") {
        const item = msg.param.statelist[0];
        assert.strictEqual(item.type, 2);
        const pngPath = path.resolve(
          __dirname,
          "../com.ulanzi.antigravityusage.ulanziPlugin",
          item.path
        );
        assert.ok(fs.existsSync(pngPath), "Rendered runtime key PNG must exist on disk");
        console.log("VERIFIED WS HANDSHAKE + KEY STATE PNG:", item.path);
        socket.destroy();
        server.close();
        process.exit(0);
      }
    }
  });
});

const { AntigravityUsageService } = require("../com.ulanzi.antigravityusage.ulanziPlugin/app/index");

server.listen(0, "127.0.0.1", () => {
  const { port } = server.address();
  console.log("Mock Ulanzi Studio WS listening on", port);
  const svc = new AntigravityUsageService("127.0.0.1", String(port));
  svc.start();
});

setTimeout(() => {
  console.error("Timeout waiting for plugin verification");
  process.exit(1);
}, 10000);
