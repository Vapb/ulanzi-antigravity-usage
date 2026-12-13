"use strict";

const zlib = require("zlib");

// Precompute CRC32 table for fast PNG encoding
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, "ascii");
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([lenBuf, crcInput, crcBuf]);
}

function encodePNG(width, height, rgba) {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    const rowStart = y * (stride + 1);
    raw[rowStart] = 0; // Filter type 0 (None)
    rgba.copy(raw, rowStart + 1, y * stride, (y + 1) * stride);
  }
  const compressed = zlib.deflateSync(raw, { level: 6 });

  return Buffer.concat([
    signature,
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", compressed),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

function clamp(v, min, max) {
  return v < min ? min : v > max ? max : v;
}

function lerp(a, b, t) {
  return a + (b - a) * t;
}

function parseHex(hex) {
  const clean = hex.replace("#", "");
  const n = parseInt(clean, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

class Surface {
  constructor(width, height) {
    this.width = width;
    this.height = height;
    this.data = Buffer.alloc(width * height * 4, 0);
  }

  blendPixel(x, y, r, g, b, a) {
    if (x < 0 || y < 0 || x >= this.width || y >= this.height || a <= 0) return;
    const idx = (y * this.width + x) * 4;
    const srcA = clamp(a, 0, 1);
    const dstA = this.data[idx + 3] / 255;
    const outA = srcA + dstA * (1 - srcA);
    if (outA <= 0) return;

    const dstR = this.data[idx];
    const dstG = this.data[idx + 1];
    const dstB = this.data[idx + 2];

    this.data[idx] = Math.round((r * srcA + dstR * dstA * (1 - srcA)) / outA);
    this.data[idx + 1] = Math.round((g * srcA + dstG * dstA * (1 - srcA)) / outA);
    this.data[idx + 2] = Math.round((b * srcA + dstB * dstA * (1 - srcA)) / outA);
    this.data[idx + 3] = Math.round(outA * 255);
  }

  // Signed distance to a rounded box centered at (cx, cy) with half-extents (hx, hy) and radius rad
  static sdRoundedBox(px, py, cx, cy, hx, hy, rad) {
    const qx = Math.abs(px - cx) - hx + rad;
    const qy = Math.abs(py - cy) - hy + rad;
    const outX = Math.max(qx, 0);
    const outY = Math.max(qy, 0);
    return Math.hypot(outX, outY) + Math.min(Math.max(qx, qy), 0) - rad;
  }

  fillRoundedRect(x, y, w, h, radius, colorTop, colorBottom, alpha = 1) {
    if (w <= 0 || h <= 0) return;
    const r = Math.min(radius, w / 2, h / 2);
    const [r1, g1, b1] = parseHex(colorTop);
    const [r2, g2, b2] = parseHex(colorBottom || colorTop);
    const cx = x + w / 2;
    const cy = y + h / 2;
    const hx = w / 2;
    const hy = h / 2;

    const minX = Math.max(0, Math.floor(x - 1));
    const maxX = Math.min(this.width - 1, Math.ceil(x + w + 1));
    const minY = Math.max(0, Math.floor(y - 1));
    const maxY = Math.min(this.height - 1, Math.ceil(y + h + 1));

    for (let py = minY; py <= maxY; py++) {
      const t = clamp((py + 0.5 - y) / Math.max(1, h), 0, 1);
      const cr = lerp(r1, r2, t);
      const cg = lerp(g1, g2, t);
      const cb = lerp(b1, b2, t);
      for (let px = minX; px <= maxX; px++) {
        const d = Surface.sdRoundedBox(px + 0.5, py + 0.5, cx, cy, hx, hy, r);
        const cov = clamp(0.5 - d, 0, 1);
        if (cov > 0) {
          this.blendPixel(px, py, cr, cg, cb, cov * alpha);
        }
      }
    }
  }

  fillRoundedRectHGrad(x, y, w, h, radius, colorLeft, colorRight, alpha = 1) {
    if (w <= 0 || h <= 0) return;
    const r = Math.min(radius, w / 2, h / 2);
    const [r1, g1, b1] = parseHex(colorLeft);
    const [r2, g2, b2] = parseHex(colorRight || colorLeft);
    const cx = x + w / 2;
    const cy = y + h / 2;
    const hx = w / 2;
    const hy = h / 2;

    const minX = Math.max(0, Math.floor(x - 1));
    const maxX = Math.min(this.width - 1, Math.ceil(x + w + 1));
    const minY = Math.max(0, Math.floor(y - 1));
    const maxY = Math.min(this.height - 1, Math.ceil(y + h + 1));

    for (let py = minY; py <= maxY; py++) {
      for (let px = minX; px <= maxX; px++) {
        const d = Surface.sdRoundedBox(px + 0.5, py + 0.5, cx, cy, hx, hy, r);
        const cov = clamp(0.5 - d, 0, 1);
        if (cov > 0) {
          const t = clamp((px + 0.5 - x) / Math.max(1, w), 0, 1);
          this.blendPixel(
            px,
            py,
            lerp(r1, r2, t),
            lerp(g1, g2, t),
            lerp(b1, b2, t),
            cov * alpha
          );
        }
      }
    }
  }

  fillClippedCapsuleHGrad(x, y, w, h, radius, fillRatio, colorLeft, colorRight, alpha = 1) {
    const ratio = clamp(fillRatio, 0, 1);
    if (w <= 0 || h <= 0 || ratio <= 0) return;
    const r = Math.min(radius, w / 2, h / 2);
    const [r1, g1, b1] = parseHex(colorLeft);
    const [r2, g2, b2] = parseHex(colorRight || colorLeft);
    const cx = x + w / 2;
    const cy = y + h / 2;
    const hx = w / 2;
    const hy = h / 2;
    const fillEdge = x + w * ratio;

    const minX = Math.max(0, Math.floor(x - 1));
    const maxX = Math.min(this.width - 1, Math.ceil(fillEdge + 1));
    const minY = Math.max(0, Math.floor(y - 1));
    const maxY = Math.min(this.height - 1, Math.ceil(y + h + 1));

    for (let py = minY; py <= maxY; py++) {
      for (let px = minX; px <= maxX; px++) {
        const d = Surface.sdRoundedBox(px + 0.5, py + 0.5, cx, cy, hx, hy, r);
        const covOuter = clamp(0.5 - d, 0, 1);
        const covFill = ratio >= 1 ? 1 : clamp(fillEdge - px, 0, 1);
        const cov = covOuter * covFill;
        if (cov > 0) {
          const t = clamp((px + 0.5 - x) / Math.max(1, w), 0, 1);
          this.blendPixel(
            px,
            py,
            lerp(r1, r2, t),
            lerp(g1, g2, t),
            lerp(b1, b2, t),
            cov * alpha
          );
        }
      }
    }
  }

  strokeRoundedRect(x, y, w, h, radius, thickness, color, alpha = 1) {
    const r = Math.min(radius, w / 2, h / 2);
    const [cr, cg, cb] = parseHex(color);
    const cx = x + w / 2;
    const cy = y + h / 2;
    const hx = w / 2;
    const hy = h / 2;
    const halfT = thickness / 2;

    const minX = Math.max(0, Math.floor(x - halfT - 2));
    const maxX = Math.min(this.width - 1, Math.ceil(x + w + halfT + 2));
    const minY = Math.max(0, Math.floor(y - halfT - 2));
    const maxY = Math.min(this.height - 1, Math.ceil(y + h + halfT + 2));

    for (let py = minY; py <= maxY; py++) {
      for (let px = minX; px <= maxX; px++) {
        const d = Math.abs(Surface.sdRoundedBox(px + 0.5, py + 0.5, cx, cy, hx, hy, r)) - halfT;
        const cov = clamp(0.5 - d, 0, 1);
        if (cov > 0) {
          this.blendPixel(px, py, cr, cg, cb, cov * alpha);
        }
      }
    }
  }

  fillCircle(cx, cy, radius, color, alpha = 1) {
    const [cr, cg, cb] = parseHex(color);
    const minX = Math.max(0, Math.floor(cx - radius - 2));
    const maxX = Math.min(this.width - 1, Math.ceil(cx + radius + 2));
    const minY = Math.max(0, Math.floor(cy - radius - 2));
    const maxY = Math.min(this.height - 1, Math.ceil(cy + radius + 2));
    for (let py = minY; py <= maxY; py++) {
      for (let px = minX; px <= maxX; px++) {
        const d = Math.hypot(px + 0.5 - cx, py + 0.5 - cy) - radius;
        const cov = clamp(0.5 - d, 0, 1);
        if (cov > 0) {
          this.blendPixel(px, py, cr, cg, cb, cov * alpha);
        }
      }
    }
  }

  // Draw 4-point Antigravity sparkle star icon
  fillSparkle(cx, cy, radius, color, alpha = 1) {
    const [cr, cg, cb] = parseHex(color);
    const minX = Math.max(0, Math.floor(cx - radius - 2));
    const maxX = Math.min(this.width - 1, Math.ceil(cx + radius + 2));
    const minY = Math.max(0, Math.floor(cy - radius - 2));
    const maxY = Math.min(this.height - 1, Math.ceil(cy + radius + 2));
    for (let py = minY; py <= maxY; py++) {
      for (let px = minX; px <= maxX; px++) {
        const nx = Math.abs(px + 0.5 - cx) / radius;
        const ny = Math.abs(py + 0.5 - cy) / radius;
        const val = Math.pow(nx, 0.55) + Math.pow(ny, 0.55);
        const d = (val - 1.0) * radius * 0.85;
        const cov = clamp(0.5 - d, 0, 1);
        if (cov > 0) {
          this.blendPixel(px, py, cr, cg, cb, cov * alpha);
        }
      }
    }
  }

  toPNG() {
    return encodePNG(this.width, this.height, this.data);
  }
}

// Crisp anti-aliased vector stroke font on normalized [0..1] x [0..1] glyph box
// Primitives:
//   ["L", x1, y1, x2, y2] -> capsule segment
//   ["A", cx, cy, rx, ry, startDeg, endDeg] -> elliptical arc sampled smoothly
const GLYPHS = {
  " ": { w: 0.45, p: [] },
  "-": { w: 0.55, p: [["L", 0.1, 0.5, 0.9, 0.5]] },
  "+": { w: 0.65, p: [["L", 0.12, 0.5, 0.88, 0.5], ["L", 0.5, 0.2, 0.5, 0.8]] },
  ".": { w: 0.3, p: [["L", 0.5, 0.88, 0.5, 0.92]] },
  "·": { w: 0.35, p: [["L", 0.5, 0.48, 0.5, 0.52]] },
  ":": { w: 0.32, p: [["L", 0.5, 0.28, 0.5, 0.32], ["L", 0.5, 0.78, 0.5, 0.82]] },
  "!": { w: 0.32, p: [["L", 0.5, 0.08, 0.5, 0.64], ["L", 0.5, 0.88, 0.5, 0.92]] },
  "/": { w: 0.5, p: [["L", 0.85, 0.08, 0.15, 0.92]] },
  "%": {
    w: 0.82,
    p: [
      ["L", 0.82, 0.1, 0.18, 0.9],
      ["A", 0.24, 0.24, 0.15, 0.15, 0, 360],
      ["A", 0.76, 0.76, 0.15, 0.15, 0, 360],
    ],
  },
  "0": {
    w: 0.68,
    p: [
      ["A", 0.5, 0.28, 0.38, 0.22, 180, 360],
      ["L", 0.12, 0.28, 0.12, 0.72],
      ["L", 0.88, 0.28, 0.88, 0.72],
      ["A", 0.5, 0.72, 0.38, 0.22, 0, 180],
    ],
  },
  "1": {
    w: 0.5,
    p: [
      ["L", 0.22, 0.24, 0.54, 0.06],
      ["L", 0.54, 0.06, 0.54, 0.94],
      ["L", 0.22, 0.94, 0.84, 0.94],
    ],
  },
  "2": {
    w: 0.66,
    p: [
      ["A", 0.5, 0.29, 0.36, 0.23, 195, 395],
      ["L", 0.81, 0.42, 0.14, 0.94],
      ["L", 0.14, 0.94, 0.88, 0.94],
    ],
  },
  "3": {
    w: 0.66,
    p: [
      ["A", 0.48, 0.27, 0.35, 0.21, 200, 445],
      ["L", 0.38, 0.48, 0.52, 0.48],
      ["A", 0.48, 0.72, 0.38, 0.22, -85, 165],
    ],
  },
  "4": {
    w: 0.68,
    p: [
      ["L", 0.7, 0.06, 0.1, 0.66],
      ["L", 0.1, 0.66, 0.92, 0.66],
      ["L", 0.7, 0.06, 0.7, 0.94],
    ],
  },
  "5": {
    w: 0.66,
    p: [
      ["L", 0.84, 0.06, 0.18, 0.06],
      ["L", 0.18, 0.06, 0.15, 0.46],
      ["A", 0.5, 0.68, 0.38, 0.26, 215, 515],
    ],
  },
  "6": {
    w: 0.68,
    p: [
      ["A", 0.52, 0.28, 0.36, 0.22, 180, 335],
      ["L", 0.16, 0.28, 0.14, 0.7],
      ["A", 0.5, 0.7, 0.36, 0.24, 0, 360],
    ],
  },
  "7": {
    w: 0.64,
    p: [
      ["L", 0.12, 0.06, 0.88, 0.06],
      ["L", 0.88, 0.06, 0.36, 0.94],
    ],
  },
  "8": {
    w: 0.68,
    p: [
      ["A", 0.5, 0.27, 0.33, 0.21, 0, 360],
      ["A", 0.5, 0.71, 0.37, 0.23, 0, 360],
    ],
  },
  "9": {
    w: 0.68,
    p: [
      ["A", 0.5, 0.3, 0.36, 0.24, 0, 360],
      ["L", 0.86, 0.3, 0.84, 0.72],
      ["A", 0.48, 0.72, 0.36, 0.22, 0, 155],
    ],
  },
  "A": {
    w: 0.7,
    p: [
      ["L", 0.1, 0.94, 0.5, 0.06],
      ["L", 0.5, 0.06, 0.9, 0.94],
      ["L", 0.24, 0.64, 0.76, 0.64],
    ],
  },
  "B": {
    w: 0.68,
    p: [
      ["L", 0.14, 0.06, 0.14, 0.94],
      ["L", 0.14, 0.06, 0.54, 0.06],
      ["L", 0.14, 0.48, 0.56, 0.48],
      ["L", 0.14, 0.94, 0.56, 0.94],
      ["A", 0.54, 0.27, 0.28, 0.21, -90, 90],
      ["A", 0.56, 0.71, 0.3, 0.23, -90, 90],
    ],
  },
  "C": {
    w: 0.68,
    p: [
      ["A", 0.52, 0.29, 0.38, 0.23, 180, 340],
      ["L", 0.14, 0.29, 0.14, 0.71],
      ["A", 0.52, 0.71, 0.38, 0.23, 20, 180],
    ],
  },
  "D": {
    w: 0.7,
    p: [
      ["L", 0.14, 0.06, 0.14, 0.94],
      ["L", 0.14, 0.06, 0.48, 0.06],
      ["L", 0.14, 0.94, 0.48, 0.94],
      ["A", 0.48, 0.5, 0.38, 0.44, -90, 90],
    ],
  },
  "E": {
    w: 0.62,
    p: [
      ["L", 0.16, 0.06, 0.16, 0.94],
      ["L", 0.16, 0.06, 0.86, 0.06],
      ["L", 0.16, 0.49, 0.76, 0.49],
      ["L", 0.16, 0.94, 0.86, 0.94],
    ],
  },
  "F": {
    w: 0.6,
    p: [
      ["L", 0.16, 0.06, 0.16, 0.94],
      ["L", 0.16, 0.06, 0.86, 0.06],
      ["L", 0.16, 0.49, 0.74, 0.49],
    ],
  },
  "G": {
    w: 0.7,
    p: [
      ["A", 0.52, 0.29, 0.38, 0.23, 180, 340],
      ["L", 0.14, 0.29, 0.14, 0.71],
      ["A", 0.52, 0.71, 0.38, 0.23, 0, 180],
      ["L", 0.9, 0.71, 0.9, 0.52],
      ["L", 0.54, 0.52, 0.9, 0.52],
    ],
  },
  "H": {
    w: 0.68,
    p: [
      ["L", 0.14, 0.06, 0.14, 0.94],
      ["L", 0.86, 0.06, 0.86, 0.94],
      ["L", 0.14, 0.49, 0.86, 0.49],
    ],
  },
  "I": {
    w: 0.34,
    p: [["L", 0.5, 0.06, 0.5, 0.94]],
  },
  "J": {
    w: 0.58,
    p: [
      ["L", 0.82, 0.06, 0.82, 0.7],
      ["A", 0.48, 0.7, 0.34, 0.24, 0, 180],
    ],
  },
  "K": {
    w: 0.68,
    p: [
      ["L", 0.14, 0.06, 0.14, 0.94],
      ["L", 0.86, 0.06, 0.16, 0.54],
      ["L", 0.36, 0.41, 0.88, 0.94],
    ],
  },
  "L": {
    w: 0.6,
    p: [
      ["L", 0.16, 0.06, 0.16, 0.94],
      ["L", 0.16, 0.94, 0.86, 0.94],
    ],
  },
  "M": {
    w: 0.82,
    p: [
      ["L", 0.1, 0.94, 0.1, 0.06],
      ["L", 0.1, 0.06, 0.5, 0.72],
      ["L", 0.5, 0.72, 0.9, 0.06],
      ["L", 0.9, 0.06, 0.9, 0.94],
    ],
  },
  "N": {
    w: 0.7,
    p: [
      ["L", 0.14, 0.94, 0.14, 0.06],
      ["L", 0.14, 0.06, 0.86, 0.94],
      ["L", 0.86, 0.94, 0.86, 0.06],
    ],
  },
  "O": {
    w: 0.72,
    p: [
      ["A", 0.5, 0.29, 0.38, 0.23, 180, 360],
      ["L", 0.12, 0.29, 0.12, 0.71],
      ["L", 0.88, 0.29, 0.88, 0.71],
      ["A", 0.5, 0.71, 0.38, 0.23, 0, 180],
    ],
  },
  "P": {
    w: 0.66,
    p: [
      ["L", 0.14, 0.06, 0.14, 0.94],
      ["L", 0.14, 0.06, 0.56, 0.06],
      ["L", 0.14, 0.52, 0.56, 0.52],
      ["A", 0.56, 0.29, 0.3, 0.23, -90, 90],
    ],
  },
  "Q": {
    w: 0.72,
    p: [
      ["A", 0.5, 0.29, 0.38, 0.23, 180, 360],
      ["L", 0.12, 0.29, 0.12, 0.71],
      ["L", 0.88, 0.29, 0.88, 0.71],
      ["A", 0.5, 0.71, 0.38, 0.23, 0, 180],
      ["L", 0.6, 0.68, 0.92, 0.96],
    ],
  },
  "R": {
    w: 0.68,
    p: [
      ["L", 0.14, 0.06, 0.14, 0.94],
      ["L", 0.14, 0.06, 0.56, 0.06],
      ["L", 0.14, 0.5, 0.56, 0.5],
      ["A", 0.56, 0.28, 0.3, 0.22, -90, 90],
      ["L", 0.52, 0.5, 0.88, 0.94],
    ],
  },
  "S": {
    w: 0.66,
    p: [
      ["A", 0.5, 0.27, 0.36, 0.21, 165, 345],
      ["L", 0.22, 0.39, 0.78, 0.59],
      ["A", 0.5, 0.72, 0.37, 0.22, -15, 165],
    ],
  },
  "T": {
    w: 0.64,
    p: [
      ["L", 0.08, 0.06, 0.92, 0.06],
      ["L", 0.5, 0.06, 0.5, 0.94],
    ],
  },
  "U": {
    w: 0.68,
    p: [
      ["L", 0.14, 0.06, 0.14, 0.7],
      ["L", 0.86, 0.06, 0.86, 0.7],
      ["A", 0.5, 0.7, 0.36, 0.24, 0, 180],
    ],
  },
  "V": {
    w: 0.68,
    p: [
      ["L", 0.1, 0.06, 0.5, 0.94],
      ["L", 0.5, 0.94, 0.9, 0.06],
    ],
  },
  "W": {
    w: 0.86,
    p: [
      ["L", 0.08, 0.06, 0.28, 0.94],
      ["L", 0.28, 0.94, 0.5, 0.28],
      ["L", 0.5, 0.28, 0.72, 0.94],
      ["L", 0.72, 0.94, 0.92, 0.06],
    ],
  },
  "X": {
    w: 0.68,
    p: [
      ["L", 0.12, 0.06, 0.88, 0.94],
      ["L", 0.88, 0.06, 0.12, 0.94],
    ],
  },
  "Y": {
    w: 0.68,
    p: [
      ["L", 0.1, 0.06, 0.5, 0.52],
      ["L", 0.9, 0.06, 0.5, 0.52],
      ["L", 0.5, 0.52, 0.5, 0.94],
    ],
  },
  "Z": {
    w: 0.66,
    p: [
      ["L", 0.12, 0.06, 0.88, 0.06],
      ["L", 0.88, 0.06, 0.12, 0.94],
      ["L", 0.12, 0.94, 0.88, 0.94],
    ],
  },
};

// Pre-compile arcs into smooth segment lists once at startup
const COMPILED_GLYPHS = {};
for (const [ch, def] of Object.entries(GLYPHS)) {
  const segs = [];
  for (const item of def.p) {
    if (item[0] === "L") {
      segs.push([item[1], item[2], item[3], item[4]]);
    } else if (item[0] === "A") {
      const [, cx, cy, rx, ry, a0, a1] = item;
      const steps = Math.max(8, Math.ceil(Math.abs(a1 - a0) / 16));
      let prevX = cx + rx * Math.cos((a0 * Math.PI) / 180);
      let prevY = cy + ry * Math.sin((a0 * Math.PI) / 180);
      for (let i = 1; i <= steps; i++) {
        const deg = a0 + ((a1 - a0) * i) / steps;
        const rad = (deg * Math.PI) / 180;
        const nx = cx + rx * Math.cos(rad);
        const ny = cy + ry * Math.sin(rad);
        segs.push([prevX, prevY, nx, ny]);
        prevX = nx;
        prevY = ny;
      }
    }
  }
  COMPILED_GLYPHS[ch] = { w: def.w, segs };
}

function distToSegmentSq(px, py, x1, y1, x2, y2) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) return (px - x1) * (px - x1) + (py - y1) * (py - y1);
  let t = ((px - x1) * dx + (py - y1) * dy) / lenSq;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  const projX = x1 + t * dx;
  const projY = y1 + t * dy;
  return (px - projX) * (px - projX) + (py - projY) * (py - projY);
}

function measureText(text, size, tracking = 0.14) {
  const upper = String(text || "").toUpperCase();
  let total = 0;
  for (let i = 0; i < upper.length; i++) {
    const g = COMPILED_GLYPHS[upper[i]] || COMPILED_GLYPHS[" "];
    total += g.w * size;
    if (i < upper.length - 1) total += tracking * size;
  }
  return total;
}

function drawText(surface, text, x, y, size, color, opts = {}) {
  const upper = String(text || "").toUpperCase();
  const weight = opts.weight || 0.125; // relative stroke radius
  const tracking = opts.tracking !== undefined ? opts.tracking : 0.14;
  const alpha = opts.alpha !== undefined ? opts.alpha : 1;
  const align = opts.align || "left";

  const totalW = measureText(upper, size, tracking);
  let cursorX = x;
  if (align === "center") cursorX = x - totalW / 2;
  else if (align === "right") cursorX = x - totalW;

  const [cr, cg, cb] = parseHex(color);
  const strokeR = Math.max(0.75, size * weight * 0.5);

  for (let i = 0; i < upper.length; i++) {
    const g = COMPILED_GLYPHS[upper[i]] || COMPILED_GLYPHS[" "];
    const gw = g.w * size;
    if (g.segs.length > 0) {
      const scaledSegs = g.segs.map(([x1, y1, x2, y2]) => [
        cursorX + x1 * gw,
        y + y1 * size,
        cursorX + x2 * gw,
        y + y2 * size,
      ]);

      const pad = Math.ceil(strokeR + 2);
      const minX = Math.max(0, Math.floor(cursorX - pad));
      const maxX = Math.min(surface.width - 1, Math.ceil(cursorX + gw + pad));
      const minY = Math.max(0, Math.floor(y - pad));
      const maxY = Math.min(surface.height - 1, Math.ceil(y + size + pad));

      for (let py = minY; py <= maxY; py++) {
        for (let px = minX; px <= maxX; px++) {
          let minDistSq = Infinity;
          const sx = px + 0.5;
          const sy = py + 0.5;
          for (let s = 0; s < scaledSegs.length; s++) {
            const seg = scaledSegs[s];
            const dSq = distToSegmentSq(sx, sy, seg[0], seg[1], seg[2], seg[3]);
            if (dSq < minDistSq) minDistSq = dSq;
          }
          const d = Math.sqrt(minDistSq) - strokeR;
          const cov = clamp(0.5 - d, 0, 1);
          if (cov > 0) {
            surface.blendPixel(px, py, cr, cg, cb, cov * alpha);
          }
        }
      }
    }
    cursorX += gw + tracking * size;
  }
}

function getLevelState(pct, warnBelow, criticalBelow) {
  if (pct === null || pct === undefined || Number.isNaN(pct)) return "unknown";
  if (pct <= criticalBelow) return "critical";
  if (pct <= warnBelow) return "warn";
  return "normal";
}

const PALETTES = {
  normal: {
    bgTop: "#0D1524",
    bgBottom: "#090E18",
    border: "#1E2D45",
    accent: "#22C55E",
    accentEnd: "#4ADE80",
    textValue: "#4ADE80",
    track: "#172235",
  },
  warn: {
    bgTop: "#221809",
    bgBottom: "#140E05",
    border: "#F59E0B",
    accent: "#F59E0B",
    accentEnd: "#FBBF24",
    textValue: "#FCD34D",
    track: "#2D210E",
  },
  critical: {
    bgTop: "#260E14",
    bgBottom: "#16070B",
    border: "#EF4444",
    accent: "#EF4444",
    accentEnd: "#F87171",
    textValue: "#FCA5A5",
    track: "#33141B",
  },
  unknown: {
    bgTop: "#111726",
    bgBottom: "#0B0F19",
    border: "#2A364F",
    accent: "#60A5FA",
    accentEnd: "#93C5FD",
    textValue: "#93C5FD",
    track: "#1B2438",
  },
};

function drawProgressBar(surface, x, y, w, h, pct, levelState, warnBelow = 30, criticalBelow = 10) {
  const pal = PALETTES[levelState] || PALETTES.normal;
  const crit = clamp(Number.isFinite(criticalBelow) ? criticalBelow : 10, 3, 45);
  const warn = clamp(Number.isFinite(warnBelow) ? warnBelow : 30, crit + 5, 85);

  // POC B · 3 Proportional Zones: | -- | ---- | -------- |
  const gap = 4.5;
  const usable = Math.max(20, w - gap * 2);
  const raw1 = Math.max(0.12, crit / 100);
  const raw2 = Math.max(0.20, (warn - crit) / 100);
  const raw3 = Math.max(0.24, (100 - warn) / 100);
  const weightSum = raw1 + raw2 + raw3;

  const zones = [
    { start: 0, end: crit, width: usable * (raw1 / weightSum), track: "#38151D", trackAlpha: 0.9 },
    { start: crit, end: warn, width: usable * (raw2 / weightSum), track: "#33230F", trackAlpha: 0.9 },
    { start: warn, end: 100, width: usable * (raw3 / weightSum), track: pal.track, trackAlpha: 1.0 },
  ];

  const rad = Math.min(5, h / 2);
  const clampedPct = pct !== null && pct !== undefined ? clamp(pct, 0, 100) : 0;
  let cx = x;

  for (const z of zones) {
    surface.fillRoundedRect(cx, y, z.width, h, rad, z.track, z.track, z.trackAlpha);
    if (pct !== null && pct !== undefined && clampedPct > z.start) {
      const frac = clamp((clampedPct - z.start) / Math.max(1, z.end - z.start), 0, 1);
      surface.fillClippedCapsuleHGrad(cx, y, z.width, h, rad, frac, pal.accent, pal.accentEnd, 1);
    }
    cx += z.width + gap;
  }
}

/**
 * Render the 196x196 Ulanzi D200X LCD Key Card
 * @param {object} opts
 *   status: "ok" | "loading" | "no_cli" | "no_auth" | "error"
 *   poolLabel: e.g. "GEMINI" | "CLAUDE" | "ALL"
 *   displayMode: "both" | "primary" | "weekly"
 *   primaryPct: number | null (0..100 remaining)
 *   primaryReset: string (e.g. "3H 42M")
 *   weeklyPct: number | null (0..100 remaining)
 *   weeklyReset: string (e.g. "4D 12H")
 *   warnBelow: number (default 30)
 *   criticalBelow: number (default 10)
 *   errorHint: string
 */
function renderUsageKeyCard(opts = {}) {
  const W = 196;
  const H = 196;
  const s = new Surface(W, H);

  const warnBelow = Number.isFinite(opts.warnBelow) ? opts.warnBelow : 30;
  const criticalBelow = Number.isFinite(opts.criticalBelow) ? opts.criticalBelow : 10;
  const displayMode = opts.displayMode || "both";
  const poolLabel = (opts.poolLabel || "GEMINI").toUpperCase();

  const pState = getLevelState(opts.primaryPct, warnBelow, criticalBelow);
  const wState = getLevelState(opts.weeklyPct, warnBelow, criticalBelow);

  // Determine overall card alert theme based on active displayed bars
  let overallState = "normal";
  if (opts.status && opts.status !== "ok") {
    overallState = opts.status === "error" || opts.status === "no_cli" ? "warn" : "unknown";
  } else {
    const activeStates =
      displayMode === "primary"
        ? [pState]
        : displayMode === "weekly"
        ? [wState]
        : [pState, wState];
    if (activeStates.includes("critical")) overallState = "critical";
    else if (activeStates.includes("warn")) overallState = "warn";
    else if (activeStates.every((st) => st === "unknown")) overallState = "unknown";
  }

  const cardPal = PALETTES[overallState];

  // 1. Rounded Card Base + Border
  s.fillRoundedRect(2, 2, W - 4, H - 4, 28, cardPal.bgTop, cardPal.bgBottom, 1);
  const borderWidth = overallState === "critical" ? 3.5 : overallState === "warn" ? 2.5 : 1.5;
  s.strokeRoundedRect(
    3,
    3,
    W - 6,
    H - 6,
    27,
    borderWidth,
    cardPal.border,
    overallState === "normal" ? 0.85 : 0.95
  );

  // 2. Top Header Bar (succinct pool name only: GEMINI / CLAUDE)
  s.fillSparkle(24, 24, 8, cardPal.accent, 1);
  drawText(s, poolLabel, 40, 16.5, 14.5, "#E2E8F0", {
    weight: 0.17,
    tracking: 0.14,
  });
  s.fillCircle(W - 22, 24, 4.5, cardPal.accent, 1);

  // Subtle divider line
  s.fillRoundedRect(16, 40, W - 32, 1.5, 0.75, "#1E293B", "#1E293B", 0.9);

  // 3. Special Non-OK States (Loading, CLI missing, Login needed, Error)
  if (opts.status && opts.status !== "ok") {
    let title = "LOADING";
    let line1 = "CHECKING";
    let line2 = "AGY QUOTA";
    if (opts.status === "no_cli") {
      title = "AGY CLI";
      line1 = "INSTALL AGY";
      line2 = "TAP RETRY";
    } else if (opts.status === "no_auth") {
      title = "AUTH REQ";
      line1 = "RUN AGY";
      line2 = "TO LOGIN";
    } else if (opts.status === "error") {
      title = "OFFLINE";
      line1 = opts.errorHint || "TAP KEY";
      line2 = "TO RETRY";
    }

    drawText(s, title, W / 2, 66, 22, cardPal.textValue, {
      align: "center",
      weight: 0.17,
    });
    drawText(s, line1, W / 2, 112, 14, "#CBD5E1", {
      align: "center",
      weight: 0.15,
    });
    drawText(s, line2, W / 2, 136, 13, "#94A3B8", {
      align: "center",
      weight: 0.14,
    });
    return s.toPNG();
  }

  // 4. Metric Layout Modes
  if (displayMode === "both") {
    // --- TOP: 5H (Primary) ---
    const pPal = PALETTES[pState];
    const pRound = opts.primaryPct != null ? Math.round(opts.primaryPct) : null;
    const pText = pRound != null ? `${pRound}%` : "--%";
    const pSize = pRound != null && pRound >= 100 ? 19.5 : 21.5;
    drawText(s, "5H", 18, 55, 15.5, "#94A3B8", { weight: 0.17 });
    if (opts.primaryReset) {
      drawText(s, opts.primaryReset, 48, 58, 11, "#64748B", {
        weight: 0.15,
        tracking: 0.11,
      });
    }
    drawText(s, pText, W - 18, pRound >= 100 ? 53 : 51, pSize, pPal.textValue, {
      align: "right",
      weight: 0.17,
      tracking: 0.11,
    });
    drawProgressBar(s, 16, 80, W - 32, 16, opts.primaryPct, pState, warnBelow, criticalBelow);

    // --- BOTTOM: WEEKLY ---
    const wPal = PALETTES[wState];
    const wRound = opts.weeklyPct != null ? Math.round(opts.weeklyPct) : null;
    const wText = wRound != null ? `${wRound}%` : "--%";
    const wSize = wRound != null && wRound >= 100 ? 19.5 : 21.5;
    drawText(s, "WK", 18, 121, 15.5, "#94A3B8", { weight: 0.17 });
    if (opts.weeklyReset) {
      drawText(s, opts.weeklyReset, 52, 124, 11, "#64748B", {
        weight: 0.15,
        tracking: 0.11,
      });
    }
    drawText(s, wText, W - 18, wRound >= 100 ? 119 : 117, wSize, wPal.textValue, {
      align: "right",
      weight: 0.17,
      tracking: 0.11,
    });
    drawProgressBar(s, 16, 147, W - 32, 16, opts.weeklyPct, wState, warnBelow, criticalBelow);
  } else {
    // Single Hero Mode ("primary" or "weekly")
    const isPrimary = displayMode === "primary";
    const pct = isPrimary ? opts.primaryPct : opts.weeklyPct;
    const reset = isPrimary ? opts.primaryReset : opts.weeklyReset;
    const label = isPrimary ? "5H PRIMARY" : "WEEKLY";
    const st = isPrimary ? pState : wState;
    const pal = PALETTES[st];
    const valStr = pct != null ? `${Math.round(pct)}%` : "--%";

    drawText(s, label, W / 2, 52, 13, "#94A3B8", {
      align: "center",
      weight: 0.15,
    });
    drawText(s, valStr, W / 2, 76, 40, pal.textValue, {
      align: "center",
      weight: 0.16,
      tracking: 0.1,
    });
    drawProgressBar(s, 16, 130, W - 32, 18, pct, st, warnBelow, criticalBelow);
    if (reset) {
      drawText(s, `RESET ${reset}`, W / 2, 160, 12, "#94A3B8", {
        align: "center",
        weight: 0.15,
      });
    }
  }

  return s.toPNG();
}

/**
 * Render the 392x196 Ulanzi D200X Wide 2x1 LCD Card
 */
function renderWideUsageKeyCard(opts = {}) {
  const W = 392;
  const H = 196;
  const s = new Surface(W, H);

  const warnBelow = Number.isFinite(opts.warnBelow) ? opts.warnBelow : 30;
  const criticalBelow = Number.isFinite(opts.criticalBelow) ? opts.criticalBelow : 10;
  const displayMode = opts.displayMode || "both";
  const poolLabel = (opts.poolLabel || "GEMINI").toUpperCase();

  const pState = getLevelState(opts.primaryPct, warnBelow, criticalBelow);
  const wState = getLevelState(opts.weeklyPct, warnBelow, criticalBelow);

  let overallState = "normal";
  if (opts.status && opts.status !== "ok") {
    overallState = opts.status === "error" || opts.status === "no_cli" ? "warn" : "unknown";
  } else {
    const activeStates =
      displayMode === "primary"
        ? [pState]
        : displayMode === "weekly"
        ? [wState]
        : [pState, wState];
    if (activeStates.includes("critical")) overallState = "critical";
    else if (activeStates.includes("warn")) overallState = "warn";
    else if (activeStates.every((st) => st === "unknown")) overallState = "unknown";
  }

  const cardPal = PALETTES[overallState];

  s.fillRoundedRect(2, 2, W - 4, H - 4, 28, cardPal.bgTop, cardPal.bgBottom, 1);
  const borderWidth = overallState === "critical" ? 3.5 : overallState === "warn" ? 2.5 : 1.5;
  s.strokeRoundedRect(
    3,
    3,
    W - 6,
    H - 6,
    27,
    borderWidth,
    cardPal.border,
    overallState === "normal" ? 0.85 : 0.95
  );

  s.fillSparkle(26, 24, 8, cardPal.accent, 1);
  drawText(s, poolLabel, 42, 16.5, 15, "#E2E8F0", {
    weight: 0.17,
    tracking: 0.14,
  });
  s.fillCircle(W - 24, 24, 4.5, cardPal.accent, 1);
  s.fillRoundedRect(18, 40, W - 36, 1.5, 0.75, "#1E293B", "#1E293B", 0.9);

  if (opts.status && opts.status !== "ok") {
    const title = opts.status === "no_cli" ? "INSTALL AGY" : opts.status === "no_auth" ? "RUN AGY TO LOGIN" : "LOADING QUOTA...";
    drawText(s, title, W / 2, 92, 20, cardPal.textValue, { align: "center", weight: 0.17 });
    return s.toPNG();
  }

  // Left Column: 5H Primary | Right Column: Weekly
  const drawCol = (x0, colW, title, reset, pct, st) => {
    const pal = PALETTES[st];
    const round = pct != null ? Math.round(pct) : null;
    const pctStr = round != null ? `${round}%` : "--%";

    drawText(s, title, x0, 56, 15, "#94A3B8", { weight: 0.17 });
    drawText(s, pctStr, x0 + colW, 52, 26, pal.textValue, { align: "right", weight: 0.17 });
    drawProgressBar(s, x0, 92, colW, 20, pct, st, warnBelow, criticalBelow);
    if (reset) {
      drawText(s, `RST ${reset}`, x0, 132, 12.5, "#64748B", { weight: 0.15 });
    }
  };

  drawCol(20, 162, "5H", opts.primaryReset, opts.primaryPct, pState);
  s.fillRoundedRect(W / 2 - 0.75, 52, 1.5, 118, 0.75, "#1E293B", "#1E293B", 0.85);
  drawCol(W / 2 + 14, 162, "WK", opts.weeklyReset, opts.weeklyPct, wState);

  return s.toPNG();
}

/**
 * Generate static manifest icons (plugin icon, category icon, action icon)
 */
function renderStaticIcon(size, variant = "plugin") {
  const s = new Surface(size, size);
  if (variant === "category" || variant === "action") {
    // Clean white/cyan monochrome glyph on transparent background for Ulanzi Studio sidebar
    const color = variant === "category" ? "#CBD5E1" : "#FFFFFF";
    s.fillSparkle(size * 0.34, size * 0.34, size * 0.22, color, 1);
    s.fillRoundedRect(size * 0.16, size * 0.64, size * 0.68, size * 0.11, size * 0.055, color, color, 0.95);
    s.fillRoundedRect(size * 0.16, size * 0.80, size * 0.46, size * 0.11, size * 0.055, color, color, 0.65);
    return s.toPNG();
  }

  // Full 196x196 default preview key card
  return renderUsageKeyCard({
    status: "ok",
    poolLabel: "GEMINI",
    displayMode: "both",
    primaryPct: 86,
    primaryReset: "3H 40M",
    weeklyPct: 72,
    weeklyReset: "4D 12H",
    warnBelow: 30,
    criticalBelow: 10,
  });
}

module.exports = {
  renderUsageKeyCard,
  renderWideUsageKeyCard,
  renderStaticIcon,
};
