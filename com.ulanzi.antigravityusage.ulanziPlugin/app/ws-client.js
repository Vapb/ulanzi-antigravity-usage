"use strict";

const http = require("http");
const crypto = require("crypto");
const EventEmitter = require("events");

/**
 * Lightweight zero-dependency RFC-6455 WebSocket client for local Ulanzi Studio IPC.
 * Works across all Node.js versions (Node 14 through Node 22+) without node_modules.
 */
class SimpleWebSocket extends EventEmitter {
  constructor(urlStr) {
    super();
    this.url = new URL(urlStr);
    this.readyState = 0; // 0=CONNECTING, 1=OPEN, 2=CLOSING, 3=CLOSED
    this._socket = null;
    this._buffer = Buffer.alloc(0);
    this._connect();
  }

  _connect() {
    const key = crypto.randomBytes(16).toString("base64");
    const expectedAccept = crypto
      .createHash("sha1")
      .update(key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11")
      .digest("base64");

    const req = http.request({
      hostname: this.url.hostname || "127.0.0.1",
      port: Number(this.url.port) || 3906,
      path: (this.url.pathname || "/") + (this.url.search || ""),
      method: "GET",
      headers: {
        Connection: "Upgrade",
        Upgrade: "websocket",
        "Sec-WebSocket-Version": "13",
        "Sec-WebSocket-Key": key,
      },
    });

    req.on("upgrade", (res, socket, head) => {
      const accept = res.headers["sec-websocket-accept"];
      if (accept !== expectedAccept) {
        socket.destroy();
        this.readyState = 3;
        this.emit("error", new Error("Invalid Sec-WebSocket-Accept"));
        return;
      }
      this._socket = socket;
      socket.setNoDelay(true);
      this.readyState = 1;
      if (head && head.length > 0) {
        this._onData(head);
      }
      socket.on("data", (chunk) => this._onData(chunk));
      socket.on("error", (err) => this.emit("error", err));
      socket.on("close", () => {
        this.readyState = 3;
        this.emit("close");
      });
      this.emit("open");
    });

    req.on("error", (err) => {
      this.readyState = 3;
      this.emit("error", err);
    });

    req.end();
  }

  _onData(chunk) {
    this._buffer = Buffer.concat([this._buffer, chunk]);
    while (this._buffer.length >= 2) {
      const firstByte = this._buffer[0];
      const secondByte = this._buffer[1];
      const opcode = firstByte & 0x0f;
      const isMasked = (secondByte & 0x80) !== 0;
      let payloadLen = secondByte & 0x7f;
      let offset = 2;

      if (payloadLen === 126) {
        if (this._buffer.length < 4) return;
        payloadLen = this._buffer.readUInt16BE(2);
        offset = 4;
      } else if (payloadLen === 127) {
        if (this._buffer.length < 10) return;
        payloadLen = Number(this._buffer.readBigUInt64BE(2));
        offset = 10;
      }

      const maskLen = isMasked ? 4 : 0;
      if (this._buffer.length < offset + maskLen + payloadLen) return;

      let payload = this._buffer.subarray(offset + maskLen, offset + maskLen + payloadLen);
      if (isMasked) {
        const mask = this._buffer.subarray(offset, offset + 4);
        const unmasked = Buffer.allocUnsafe(payload.length);
        for (let i = 0; i < payload.length; i++) {
          unmasked[i] = payload[i] ^ mask[i & 3];
        }
        payload = unmasked;
      }

      this._buffer = this._buffer.subarray(offset + maskLen + payloadLen);

      if (opcode === 0x1) {
        this.emit("message", payload.toString("utf8"));
      } else if (opcode === 0x8) {
        this.close();
        return;
      } else if (opcode === 0x9) {
        this._sendFrame(0x0a, payload); // Pong
      }
    }
  }

  _sendFrame(opcode, payloadBuf) {
    if (this.readyState !== 1 || !this._socket) return;
    const len = payloadBuf.length;
    let headerLen = 2;
    if (len >= 65536) headerLen = 10;
    else if (len >= 126) headerLen = 4;

    const frame = Buffer.allocUnsafe(headerLen + 4 + len);
    frame[0] = 0x80 | (opcode & 0x0f); // FIN + opcode

    if (len < 126) {
      frame[1] = 0x80 | len; // Client frames MUST be masked
    } else if (len < 65536) {
      frame[1] = 0x80 | 126;
      frame.writeUInt16BE(len, 2);
    } else {
      frame[1] = 0x80 | 127;
      frame.writeBigUInt64BE(BigInt(len), 2);
    }

    const mask = crypto.randomBytes(4);
    mask.copy(frame, headerLen);
    for (let i = 0; i < len; i++) {
      frame[headerLen + 4 + i] = payloadBuf[i] ^ mask[i & 3];
    }

    this._socket.write(frame);
  }

  send(text) {
    const buf = Buffer.isBuffer(text) ? text : Buffer.from(String(text), "utf8");
    this._sendFrame(0x1, buf);
  }

  close() {
    if (this.readyState >= 2) return;
    this.readyState = 2;
    if (this._socket) {
      try {
        this._sendFrame(0x8, Buffer.alloc(0));
        this._socket.end();
      } catch {}
    }
    this.readyState = 3;
  }
}

module.exports = { SimpleWebSocket };
